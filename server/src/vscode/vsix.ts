import { crc32 } from 'node:zlib';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Package the companion extension (vscode-ext/claude-console-bridge) as a .vsix — a
 * plain zip with two manifest files — so the VS Code server's own CLI can install it.
 * Stored (uncompressed) entries: the extension is two small files, and this keeps the
 * writer dependency-free.
 */
function zip(entries: { name: string; data: Buffer }[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data) >>> 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // version needed
    head.writeUInt16LE(0x0800, 6); // utf-8 names
    head.writeUInt16LE(0, 8); // stored
    head.writeUInt32LE(0, 10); // time/date
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(e.data.length, 18);
    head.writeUInt32LE(e.data.length, 22);
    head.writeUInt16LE(name.length, 26);
    head.writeUInt16LE(0, 28);
    local.push(head, name, e.data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt32LE(0, 12);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(e.data.length, 20);
    dir.writeUInt32LE(e.data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += head.length + name.length + e.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const xml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** Build the .vsix for the extension in `srcDir`; returns its id ("publisher.name") and version. */
export async function buildVsix(srcDir: string, outFile: string): Promise<{ id: string; version: string }> {
  const pkgRaw = await fs.readFile(path.join(srcDir, 'package.json'));
  const pkg = JSON.parse(pkgRaw.toString('utf8')) as { name: string; publisher: string; version: string; displayName?: string; description?: string; engines: { vscode: string } };
  const files = (await fs.readdir(srcDir)).filter((f) => !f.startsWith('.'));
  const entries = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/>' +
          '<Default Extension=".vsixmanifest" ContentType="text/xml"/><Default Extension=".md" ContentType="text/markdown"/></Types>',
      ),
    },
    {
      name: 'extension.vsixmanifest',
      data: Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">` +
          `<Metadata><Identity Language="en-US" Id="${xml(pkg.name)}" Version="${xml(pkg.version)}" Publisher="${xml(pkg.publisher)}"/>` +
          `<DisplayName>${xml(pkg.displayName ?? pkg.name)}</DisplayName><Description xml:space="preserve">${xml(pkg.description ?? '')}</Description>` +
          `<Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(pkg.engines.vscode)}"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/></Properties></Metadata>` +
          `<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>` +
          `<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`,
      ),
    },
    ...(await Promise.all(files.map(async (f) => ({ name: `extension/${f}`, data: await fs.readFile(path.join(srcDir, f)) })))),
  ];
  await fs.writeFile(outFile, zip(entries));
  return { id: `${pkg.publisher}.${pkg.name}`, version: pkg.version };
}
