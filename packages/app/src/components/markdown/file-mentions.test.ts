import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  option,
  tuple,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import { recognizeTextLinks } from "react-native-enriched-markdown/src/web/recognizeTextLinks";
import type { ASTNode } from "react-native-enriched-markdown/src/web/types";
import { classifyForResolution } from "@/assistant-file-links/resolver";
import { markdownLinkSource, prepareMarkdownSource } from "./source";

// Every way an agent names a file in a reply, rendered through the same recognition the web
// engine runs and resolved the way a click resolves it.
const ROOT = "/Users/me/project";

interface Mention {
  sourceType: "markdown" | "inline-code" | "text";
  url: string;
  resolution: ReturnType<typeof classifyForResolution>;
}

async function linksIn(markdown: string): Promise<Mention[]> {
  const prepared = prepareMarkdownSource(markdown, ROOT);
  const tree = recognizeTextLinks(
    await parseMarkdown(prepared.render(), { latexMath: false, hardSoftBreaks: true }),
    prepared.linkRecognition.text,
    prepared.linkRecognition.inlineCode,
  );
  const mentions: Mention[] = [];
  function collect(node: ASTNode) {
    if (node.type !== "Link") {
      node.children?.forEach(collect);
      return;
    }
    const url = String(node.attributes?.url);
    let sourceType: Mention["sourceType"] = "markdown";
    if (node.attributes?.recognizedLink === "true") {
      sourceType = node.children?.[0]?.type === "Code" ? "inline-code" : "text";
    }
    const resolution = classifyForResolution(markdownLinkSource(url, sourceType), {
      workspaceRoot: ROOT,
    });
    mentions.push({ sourceType, url, resolution });
  }
  collect(tree);
  return mentions;
}

function opens({ resolution }: Mention): string {
  if (resolution.kind === "needsLookup") return `lookup ${resolution.ambiguousQuery}`;
  if (resolution.value.kind !== "file") return resolution.value.kind;
  const { path, lineStart } = resolution.value.target;
  return lineStart ? `${path}:${lineStart}` : path;
}

/** `<source>:<link text> -> <file path | lookup query | ignored>` for each link in `markdown`. */
async function fileMentions(markdown: string): Promise<string[]> {
  const links = await linksIn(markdown);
  return links.map((link) => `${link.sourceType}:${link.url} -> ${opens(link)}`);
}

const folder = constantFrom(
  "src",
  "docs",
  "records",
  "q3",
  ".github",
  "@scope",
  "Ảnh cưới",
  "2026-09-25_order",
  "my-app",
);
const plainFolder = folder.filter((name) => !name.includes(" ")); // Words in a sentence end at a space.
const fileName = tuple(
  constantFrom("report", "a", "index.test", "hóa_đơn", "contract_as-sent", "README"),
  constantFrom(
    "pdf",
    "xlsx",
    "docx",
    "ts",
    "tsx",
    "csv",
    "json",
    "md",
    "mp4",
    "png",
    "tar.gz",
    "PDF",
  ),
).map((parts) => parts.join("."));
const extensionless = constantFrom("Makefile", "Dockerfile", "LICENSE");
const PLACES = {
  sentence: (path: string) => `The numbers are in ${path}, I checked them.`,
  "end of a sentence": (path: string) => `I wrote ${path}.`,
  list: (path: string) => `- first\n- ${path}: done`,
  code: (path: string) => `Look at \`${path}\` first.`,
  "code block": (path: string) => `Here it is:\n\n\`\`\`\n${path}\n\`\`\`\n\nTell me.`,
};
const inWords = constantFrom(PLACES.sentence, PLACES["end of a sentence"], PLACES.list);
const inCode = constantFrom(PLACES.code, PLACES["code block"]);

test("rule: a file the agent names in a reply opens that file, wherever he writes it", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom("", "~/", "/tmp/", `${ROOT}/`),
      array(plainFolder, { minLength: 1, maxLength: 4 }),
      fileName,
      option(integer({ min: 1, max: 900 })),
      inWords,
      inCode,
      extensionless,
      async (start, folders, name, line, words, code, bare) => {
        const path = `${start}${folders.join("/")}/${name}`;
        const named = line === null ? path : `${path}:${line}`;
        const fromRoot = (text: string) => text.replace(`${ROOT}/`, "").replace(/^lookup /, "");
        for (const [markdown, file] of [
          [words(named), path],
          [code(named), path],
          // A folder with a space can only be told apart inside code.
          [
            code(`~/Ảnh cưới/${folders.join("/")}/${name}`),
            `~/Ảnh cưới/${folders.join("/")}/${name}`,
          ],
          [code(`${folders.join("/")}/${bare}`), `${folders.join("/")}/${bare}`],
          [code(name), name],
        ]) {
          const links = await linksIn(markdown);
          const opened = links.map((link) => fromRoot(opens(link)).replace(/:\d+$/, ""));
          expect(opened, markdown).toEqual([fromRoot(file)]);
        }
      },
    ),
  );
});

const host = tuple(
  array(constantFrom("docs", "wiki", "api-2", "khang5687", "3d"), { maxLength: 2 }),
  constantFrom("github", "paseo", "node-js", "x"),
  constantFrom("com", "org", "vn", "dev", "io", "co"), // `.sh` is a script first.
).map(([sub, name, end]) => [...sub, name, end].join("."));
const page = array(
  constantFrom(
    "owner",
    "repo",
    "blob",
    "main",
    "src",
    "README.md",
    "app.ts",
    "v1.2",
    "tin-tức",
    "123",
  ),
  { minLength: 1, maxLength: 4 },
).map((parts) => parts.join("/"));

test("rule: a web address without https:// opens on the web, and nothing after a host opens as a file", async () => {
  await assertProperty(
    asyncProperty(
      host,
      page,
      constantFrom("", "?tab=readme", "#L12"),
      constantFrom("v1.2", "10.0.0.7", "Node.js", "host.local:8080"),
      inWords,
      constantFrom(PLACES.code, PLACES.list),
      async (site, path, rest, hostLike, words, anywhere) => {
        const address = `${site}/${path}${rest}`;
        const links = await linksIn(words(address));
        expect(links.map((link) => link.resolution)).toEqual([
          { kind: "resolved", value: { kind: "external", url: `https://${address}` } },
        ]);

        const notFiles = await linksIn(anywhere(`${hostLike}/build/${path}`));
        expect(["ignored", "external"]).toEqual(expect.arrayContaining(notFiles.map(opens)));
      },
    ),
  );
});

describe("files the agent names open from the reply", () => {
  it.each<[string, string, string[]]>([
    [
      "a document path in inline code",
      "`records/wholesale/2026-09-25_order/contract_as-sent.pdf`",
      [
        "inline-code:records/wholesale/2026-09-25_order/contract_as-sent.pdf -> lookup records/wholesale/2026-09-25_order/contract_as-sent.pdf",
      ],
    ],
    [
      "documents, data, media and archives under a directory",
      "`data/export.csv` `img/a.JPG` `out/archive.tar.gz` `keys/id_rsa.pub` `notebooks/a.ipynb`",
      [
        "inline-code:data/export.csv -> lookup data/export.csv",
        "inline-code:img/a.JPG -> lookup img/a.JPG",
        "inline-code:out/archive.tar.gz -> lookup out/archive.tar.gz",
        "inline-code:keys/id_rsa.pub -> lookup keys/id_rsa.pub",
        "inline-code:notebooks/a.ipynb -> lookup notebooks/a.ipynb",
      ],
    ],
    [
      "a document path in prose",
      "See docs/report.pdf and records/q3/order/contract.pdf.",
      [
        "text:docs/report.pdf -> /Users/me/project/docs/report.pdf",
        "text:records/q3/order/contract.pdf -> /Users/me/project/records/q3/order/contract.pdf",
      ],
    ],
    [
      "a bare document name",
      "Open report.pdf or `invoice.xlsx`.",
      ["text:report.pdf -> lookup report.pdf", "inline-code:invoice.xlsx -> lookup invoice.xlsx"],
    ],
    [
      "a path alone in a fence",
      "Here it is:\n\n```\nrecords/q3/contract.pdf\n```\n\nThere are two mistakes.",
      ["inline-code:records/q3/contract.pdf -> lookup records/q3/contract.pdf"],
    ],
    [
      "several paths in a tilde fence",
      "~~~text\nsrc/a.ts\n/tmp/build.log\n~~~",
      ["inline-code:src/a.ts -> lookup src/a.ts", "inline-code:/tmp/build.log -> /tmp/build.log"],
    ],
    [
      "a path fence against a paragraph, in a list and in a quote",
      "Here:\n```\ndocs/a.md\n```\nThen.\n\n1. Open:\n   ```\n   docs/b.md\n   ```\n\n> ```\n> docs/c.md\n> ```",
      [
        "inline-code:docs/a.md -> lookup docs/a.md",
        "inline-code:docs/b.md -> lookup docs/b.md",
        "inline-code:docs/c.md -> lookup docs/c.md",
      ],
    ],
    [
      "home paths with spaces",
      "`~/Library/Application Support/Paseo/config.json` and `/Users/me/My Docs/final report.pdf`",
      [
        "inline-code:~/Library/Application Support/Paseo/config.json -> ~/Library/Application Support/Paseo/config.json",
        "inline-code:/Users/me/My Docs/final report.pdf -> /Users/me/My Docs/final report.pdf",
      ],
    ],
    [
      "home paths in prose and through $HOME",
      "Check ~/.zshrc and ./run.sh, then `$HOME/.ssh/config`.",
      [
        "text:~/.zshrc -> ~/.zshrc",
        "text:./run.sh -> /Users/me/project/run.sh",
        "inline-code:$HOME/.ssh/config -> ~/.ssh/config",
      ],
    ],
    [
      "files without an extension",
      "Edit the Makefile, `src/Dockerfile` and `.github/CODEOWNERS`.",
      [
        "text:Makefile -> lookup Makefile",
        "inline-code:src/Dockerfile -> lookup src/Dockerfile",
        "inline-code:.github/CODEOWNERS -> lookup .github/CODEOWNERS",
      ],
    ],
    [
      "dotfiles in prose",
      "Set it in .env.local and .npmrc.",
      ["text:.env.local -> lookup .env.local", "text:.npmrc -> lookup .npmrc"],
    ],
    [
      "folders",
      "`src/components/` and `packages/app/src`",
      [
        "inline-code:src/components/ -> lookup src/components",
        "inline-code:packages/app/src -> lookup packages/app/src",
      ],
    ],
    [
      "paths before sentence and Unicode punctuation",
      "In src/app.ts: fixed. See src/a.ts… and src/b.ts—then “src/c.ts” and 说明.md，done",
      [
        "text:src/app.ts -> /Users/me/project/src/app.ts",
        "text:src/a.ts -> /Users/me/project/src/a.ts",
        "text:src/b.ts -> /Users/me/project/src/b.ts",
        "text:src/c.ts -> /Users/me/project/src/c.ts",
        "text:说明.md -> lookup 说明.md",
      ],
    ],
    [
      "an authored link to a document",
      "[the contract](records/q3/contract.pdf)",
      ["markdown:records/q3/contract.pdf -> /Users/me/project/records/q3/contract.pdf"],
    ],
  ])("%s", async (_name, markdown, expected) => {
    expect(await fileMentions(markdown)).toEqual(expected);
  });

  it.each<[string, string]>([
    ["shell commands", "`/usr/bin/env python3 script.py` `~/bin/tool --flag x.ts` `cd ~/a && ls`"],
    ["a fence of commands", "```bash\ncat src/app.ts\n```"],
    ["a script path in a bash fence", "```bash\n/home/k/jobs/keys-and-restart.sh\n```"],
    [
      "a script path in a bash fence with a host",
      "```bash host=srv_35EKhrgh8qqs\n/home/k/jobs/keys-and-restart.sh\n```",
    ],
    ["a path in a console fence", "```console\n$ src/run.sh\n```"],
    ["a fence that mixes paths and notes", "```\nsrc/app.ts # entry\n```"],
    ["a fence of quoted paths", '```json\n"src/app.ts"\n```'],
    ["an unfinished fence", "```\ndocs/report.pdf"],
    ["a relative path with spaces", "`docs/My Notes.md`"],
    ["words with dots and slashes", "I/O.Read and/or 1/2.5x client/server ASP.NET .NET Profile"],
    ["capitalised words that name files only in code", "Read the README and NOTICE."],
  ])("leaves %s as text", async (_name, markdown) => {
    expect(await fileMentions(markdown)).toEqual([]);
  });

  it.each([
    "```bash\n/home/k/jobs/keys-and-restart.sh\n```",
    "```bash host=srv_35EKhrgh8qqs cwd=~/x\n/home/k/jobs/a.sh\n~/jobs/b.sh\n```",
    "~~~sh\nscripts/build.sh\n~~~",
  ])("keeps the shell fence %j a code block", (markdown) => {
    expect(prepareMarkdownSource(markdown, ROOT).render()).toBe(markdown);
  });
});
