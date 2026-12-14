"""One API-fallback chat turn: litellm -> Anthropic Messages API, streamed.

Control Cabin runs this when a Claude Code session cannot answer (usage limit,
stall) and the user explicitly asks for the turn to go through their API key.
It is spawned by server/src/chat/fallback.ts with an argv array and a minimal
environment: ANTHROPIC_API_KEY is the only secret it ever sees.

stdin:  one JSON object {model, system, messages, max_tokens, effort}
stdout: JSON lines
          {"t": "delta", "text": "..."}                       streamed answer text
          {"t": "done", "text", "finish", "usage", "cost_usd"}  exactly once on success
          {"t": "error", "error": "...", "kind": "..."}          exactly once on failure
"""

import json
import os
import sys

# USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
# (read 2026-10-29). input, output, cache hit, cache write (5-minute TTL).
# Haiku 5.5 doubles as two rows: prompts over 100K tokens bill at the second.
PRICES = {
    "claude-opus-5-5": (4.00, 20.00, 0.20, 5.00),
    "claude-sonnet-5-5": (2.00, 10.00, 0.10, 2.50),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
}
HAIKU_LONG = (0.50, 2.50, 0.05, 0.625)


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def cost_usd(model, usage):
    """None when the model is not in the table: tokens are still reported."""
    price = PRICES.get(model)
    if price is None:
        return None
    prompt = usage["input"] + usage["cache_read"] + usage["cache_write"]
    if model == "claude-haiku-5-5" and prompt > 100_000:
        price = HAIKU_LONG
    p_in, p_out, p_hit, p_write = price
    return (
        usage["input"] * p_in
        + usage["output"] * p_out
        + usage["cache_read"] * p_hit
        + usage["cache_write"] * p_write
    ) / 1_000_000


def read_usage(usage):
    """litellm's Usage counts cached tokens inside prompt_tokens; split them back out."""

    def num(obj, name):
        value = getattr(obj, name, None) if obj is not None else None
        return int(value) if isinstance(value, (int, float)) else 0

    cache_read = num(usage, "cache_read_input_tokens")
    if not cache_read:
        cache_read = num(getattr(usage, "prompt_tokens_details", None), "cached_tokens")
    cache_write = num(usage, "cache_creation_input_tokens")
    prompt = num(usage, "prompt_tokens")
    return {
        "input": max(0, prompt - cache_read - cache_write),
        "output": num(usage, "completion_tokens"),
        "cache_read": cache_read,
        "cache_write": cache_write,
    }


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    req = json.loads(sys.stdin.read())
    model = str(req["model"])
    messages = [{"role": "system", "content": req["system"]}] + list(req["messages"])
    # One cache breakpoint on the newest message: the next turn resends this
    # whole prefix and reads it from cache instead of paying for it again.
    last = messages[-1]
    messages[-1] = {
        "role": last["role"],
        "content": [{"type": "text", "text": last["content"], "cache_control": {"type": "ephemeral"}}],
    }

    try:
        import litellm
    except Exception as exc:  # a missing venv is a setup problem, not an API one
        emit({"t": "error", "kind": "setup", "error": f"litellm is not installed for {sys.executable}: {exc}"})
        return 2

    kwargs = {
        "model": f"anthropic/{model}",
        "messages": messages,
        "max_tokens": int(req.get("max_tokens") or 64000),
        "stream": True,
        "stream_options": {"include_usage": True},
        "api_key": os.environ.get("ANTHROPIC_API_KEY", ""),
        "timeout": 900,
    }
    # Effort goes to Anthropic as output_config, never as litellm's generic
    # reasoning_effort: that one can map to a thinking budget, which Opus 5.5
    # and Sonnet 5.5 reject with a 400. Thinking itself is left to the model's
    # default (adaptive on every current model).
    if req.get("effort"):
        kwargs["output_config"] = {"effort": req["effort"]}

    parts = []
    finish = None
    usage = None
    try:
        for chunk in litellm.completion(**kwargs):
            if getattr(chunk, "usage", None):
                usage = chunk.usage
            choice = chunk.choices[0] if chunk.choices else None
            if choice is None:
                continue
            text = getattr(choice.delta, "content", None)
            if text:
                parts.append(text)
                emit({"t": "delta", "text": text})
            if choice.finish_reason:
                finish = choice.finish_reason
    except litellm.AuthenticationError as exc:
        emit({"t": "error", "kind": "auth", "error": f"The API key was rejected: {exc}"})
        return 1
    except litellm.RateLimitError as exc:
        emit({"t": "error", "kind": "rate_limit", "error": f"API rate limit: {exc}"})
        return 1
    except litellm.ContextWindowExceededError as exc:
        emit({"t": "error", "kind": "context", "error": f"The conversation is too long for {model}: {exc}"})
        return 1
    except litellm.BadRequestError as exc:
        emit({"t": "error", "kind": "bad_request", "error": f"The API refused the request: {exc}"})
        return 1
    except litellm.NotFoundError as exc:
        emit({"t": "error", "kind": "model", "error": f"The API does not know {model}: {exc}"})
        return 1
    except (litellm.APIConnectionError, litellm.Timeout) as exc:
        emit({"t": "error", "kind": "network", "error": f"Could not reach the API: {exc}"})
        return 1
    # In litellm 1.106.2 these three are NOT subclasses of litellm.APIError
    # (they derive from the openai package's classes), so each is named here.
    except (litellm.InternalServerError, litellm.ServiceUnavailableError) as exc:
        emit({"t": "error", "kind": "overloaded", "error": f"The API is overloaded or failing — try again shortly: {exc}"})
        return 1
    except litellm.APIError as exc:
        emit({"t": "error", "kind": "api", "error": f"API error: {exc}"})
        return 1
    except Exception as exc:  # anything else still ends as one protocol line, not a traceback
        emit({"t": "error", "kind": "unexpected", "error": f"{type(exc).__name__}: {exc}"})
        return 1

    counted = read_usage(usage)
    emit({"t": "done", "text": "".join(parts), "finish": finish, "usage": counted, "cost_usd": cost_usd(model, counted)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
