import SwiftUI

/// The agent asking *you* something.
///
/// `AskUserQuestion` arrives as a permission request — the CLI raises it even
/// under bypassPermissions — and the chosen options ride back on the tool input
/// as `answers`, keyed by the question text. Rendered as an ordinary permission
/// card it was a wall of JSON with an Allow button, so the tool ran on and
/// reported "The user did not answer the questions."
struct QuestionCardView: View {
    let request: PermissionRequest
    var onSubmit: ([String: String]) -> Void
    var onSkip: () -> Void

    /// question id → chosen labels. "Other" is free text, which the tool's own
    /// description promises is always offered.
    @State private var picked: [String: [String]] = [:]
    @State private var other: [String: String] = [:]
    @State private var writingOther: Set<String> = []
    @State private var sent = false
    @FocusState private var focusedOther: String?

    private var questions: [AskQuestion] { request.questions }

    private func answer(for question: AskQuestion) -> String {
        if writingOther.contains(question.id) {
            let custom = (other[question.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !custom.isEmpty { return custom }
            return ""
        }
        return (picked[question.id] ?? []).joined(separator: ", ")
    }

    private var answeredCount: Int { questions.filter { !answer(for: $0).isEmpty }.count }
    private var complete: Bool { answeredCount == questions.count && !questions.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            VStack(alignment: .leading, spacing: 20) {
                ForEach(questions) { question in
                    questionBlock(question)
                }
            }
            .padding(16)
            footer
        }
        .background(Palette.card)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Palette.accentInk.opacity(0.35), lineWidth: 1))
        .accessibilityElement(children: .contain)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(questions.count == 1 ? "A question for you" : "\(questions.count) questions for you")
                .font(Typo.bodyEmphasis)
            Text("\(answeredCount) of \(questions.count) answered")
                .font(Typo.meta).foregroundStyle(Palette.muted)
            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) { Divider().overlay(Palette.border) }
    }

    @ViewBuilder
    private func questionBlock(_ question: AskQuestion) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if !question.header.isEmpty {
                    Text(question.header)
                        .font(Typo.text(11))
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(Palette.secondary)
                        .foregroundStyle(Palette.inkSecondary)
                        .clipShape(Capsule())
                }
                if question.multiSelect {
                    Text("choose any").font(Typo.meta).foregroundStyle(Palette.muted)
                }
            }
            Text(question.question)
                .font(Typo.body)
                .fixedSize(horizontal: false, vertical: true)

            VStack(spacing: 8) {
                ForEach(question.options) { option in
                    optionRow(question, option)
                }
                otherRow(question)
            }
        }
    }

    private func optionRow(_ question: AskQuestion, _ option: AskOption) -> some View {
        let on = !writingOther.contains(question.id) && (picked[question.id] ?? []).contains(option.label)
        return Button {
            writingOther.remove(question.id)
            var current = picked[question.id] ?? []
            if question.multiSelect {
                if let index = current.firstIndex(of: option.label) { current.remove(at: index) }
                else { current.append(option.label) }
            } else {
                current = [option.label]
            }
            picked[question.id] = current
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 17))
                    .foregroundStyle(on ? Palette.primary : Palette.muted.opacity(0.5))
                VStack(alignment: .leading, spacing: 3) {
                    Text(option.label).font(Typo.bodyEmphasis).foregroundStyle(Palette.ink)
                    if !option.detail.isEmpty {
                        Text(option.detail)
                            .font(Typo.meta).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let preview = option.preview, !preview.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(preview).font(Typo.mono(11)).foregroundStyle(Palette.inkSecondary)
                                .padding(8)
                        }
                        .background(Palette.terminalGround)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .frame(minHeight: 44)
            .background(on ? Palette.accent : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .stroke(on ? Palette.accentInk.opacity(0.6) : Palette.border, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(sent)
        .accessibilityLabel("\(option.label). \(option.detail)")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    @ViewBuilder
    private func otherRow(_ question: AskQuestion) -> some View {
        if writingOther.contains(question.id) {
            TextField("Your own answer…", text: Binding(
                get: { other[question.id] ?? "" },
                set: { other[question.id] = $0 }
            ))
            .font(Typo.input)
            .focused($focusedOther, equals: question.id)
            .textFieldStyle(.plain)
            .padding(12)
            .frame(minHeight: 44)
            .background(Palette.ground)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Palette.accentInk.opacity(0.6), lineWidth: 1))
            .disabled(sent)
        } else {
            Button {
                picked[question.id] = []
                writingOther.insert(question.id)
                focusedOther = question.id
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "square.and.pencil").font(.system(size: 13))
                    Text("Something else").font(Typo.secondary)
                    Spacer()
                }
                .foregroundStyle(Palette.muted)
                .padding(12)
                .frame(minHeight: 44)
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(Palette.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(sent)
        }
    }

    private var footer: some View {
        HStack(spacing: 14) {
            PrimaryButton(title: sent ? "Sent" : (complete ? "Send answers" : "Answer all \(questions.count)")) {
                guard complete, !sent else { return }
                var answers: [String: String] = [:]
                for question in questions {
                    let value = answer(for: question)
                    if !value.isEmpty { answers[question.question] = value }
                }
                sent = true
                onSubmit(answers)
            }
            .disabled(!complete || sent)
            .opacity(complete && !sent ? 1 : 0.5)

            Button("Skip") {
                sent = true
                onSkip()
            }
            .font(Typo.meta)
            .foregroundStyle(Palette.muted)
            .disabled(sent)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .overlay(alignment: .top) { Divider().overlay(Palette.border) }
    }
}
