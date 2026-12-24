import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { describe, expect, test } from "vitest";
import {
  addedSentence,
  commandName,
  commandSteps,
  pendingCommands,
  todoSentence,
  type CommandStep,
} from "./command-steps";

const command = (
  label: string,
  code: string,
  extra: Partial<AgentOwnerTodoCommand> = {},
): AgentOwnerTodoCommand => ({ label, code, info: "bash", ...extra });

const todo = (id: string, commands?: AgentOwnerTodoCommand[]): AgentOwnerTodo => ({
  id,
  text: id,
  listedAt: "2026-01-01T00:00:00Z",
  ...(commands ? { commands } : {}),
});

const RAN = "2026-01-01T00:05:00Z";

describe("commandSteps", () => {
  test("only the first step he has not run is the current one", () => {
    const steps = commandSteps([
      command("C4", "echo a", { ranAt: RAN }),
      command("C5", "echo b"),
      command("C6", "echo c"),
    ]);
    expect(steps.map((step) => [step.ran, step.current])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
  });

  test("a block Run cannot start is never the current step", () => {
    const steps = commandSteps([command("C4", "x = 1", { info: "python" }), command("C5", "ls")]);
    expect(steps.map((step) => [step.run !== null, step.current])).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  test("tells an agent that did not say from a host or ask older than titles", () => {
    const kinds = commandSteps([
      command("C4", "ls", { title: "lists the files" }),
      command("C5", "ls", { title: "" }),
      command("C6", "ls"),
    ]).map((step) => step.title.kind);
    expect(kinds).toEqual(["said", "unsaid", "unknown"]);
  });

  test("needs his password when a command word is sudo", () => {
    const needs = (code: string) => commandSteps([command("C4", code)])[0].needsPassword;
    expect(needs("sudo ./install.sh")).toBe(true);
    expect(needs("cd /tmp && LANG=C sudo ./install.sh")).toBe(true);
    expect(needs("echo sudo ./install.sh")).toBe(false);
    expect(needs("./sudo-notes.sh")).toBe(false);
  });
});

describe("the title of a command", () => {
  const SUDO = "sudo ./go.sh";
  const shown = (title: string, code = SUDO) => {
    const step = commandSteps([command("C7", code, { title })])[0];
    return step.title.kind === "said" ? step.title.text : step.title.kind;
  };

  test("leaves out a closing bracket that only repeats the password", () => {
    // The owner's own card (2026-12-24).
    const opens = "opens a private address so your iPad can install the app";
    expect(shown(`${opens} (needs your sudo password)`)).toBe(
      "Opens a private address so your iPad can install the app",
    );
    expect(shown("install the updated broker (needs sudo)")).toBe("Install the updated broker");
    expect(shown("cài bản mới (cần mật khẩu của bạn)")).toBe("Cài bản mới");
    expect(shown("đổi cổng (hỏi mật khẩu sudo)")).toBe("Đổi cổng");
  });

  test("keeps a bracket that says more, or that nothing else says", () => {
    expect(shown("store the token (it will ask you to paste it)")).toBe(
      "Store the token (it will ask you to paste it)",
    );
    expect(shown("sign in (needs your Cloudflare password)")).toBe(
      "Sign in (needs your Cloudflare password)",
    );
    expect(shown("restart it (no sudo needed)")).toBe("Restart it (no sudo needed)");
    expect(shown("open the vault (needs your password)", "vault open")).toBe(
      "Open the vault (needs your password)",
    );
  });

  test("a title that is only the password says nothing about the command", () => {
    expect(shown("(needs sudo)")).toBe("unsaid");
    // The host has already taken the bracket off this one.
    expect(shown("needs your sudo password")).toBe("unsaid");
    expect(shown("needs sudo", "ls")).toBe("Needs sudo");
  });

  test("starts with a capital, except a name or a file", () => {
    expect(shown("iPad gets the new build")).toBe("iPad gets the new build");
    expect(shown("fork-update.sh builds the app")).toBe("fork-update.sh builds the app");
    expect(shown("Docker starts again")).toBe("Docker starts again");
  });

  test("keeps the agent's own first letter after a colon", () => {
    const name = (title: string, code = SUDO) => commandName(command("C7", code, { title }));
    expect(name("opens a private address (needs sudo)")).toBe("opens a private address");
    expect(name("(needs sudo)")).toBe("C7");
  });
});

describe("addedSentence", () => {
  const added = (text: string, label: string, title: string, code = "echo a") =>
    addedSentence(text, commandSteps([command(label, code, { title })])[0]);

  test.each([
    // The owner's own card (2026-12-24).
    [
      "run C7 (in my 08:10 report) so your iPad can install the app and you can test both pens.",
      "C7",
      "opens a private address so your iPad can install the app (needs your sudo password)",
    ],
    ["run C19 (deletes the leftover folder)", "C19", "deletes the leftover folder"],
    ["Run C4 so agents can publish theLink's site", "C4", "store the Cloudflare token"],
    ["please run C7 above", "C7", "opens a private address"],
    ["run C7 (see above), to install the app", "C7", "opens a private address"],
    ["install the updated broker (C4)", "C4", "installs the updated broker"],
    ["chạy C3 (ở trên) để iPad cài được bản mới", "C3", "mở địa chỉ riêng"],
  ])("nothing: %s", (text, label, title) => {
    expect(added(text, label, title)).toBeNull();
  });

  test.each([
    ["run C19, then restart the phone", "C19", "deletes the leftover folder"],
    ["run C19 (close Chrome first)", "C19", "deletes the leftover folder"],
    ["run C7 so the app installs, open it and tap Allow", "C7", "installs the app"],
    ["run C7 so the app installs. Restart the phone", "C7", "installs the app"],
    ["run C7 so you can sign in before Friday", "C7", "opens the page"],
    ["run C7 when the old phone is on the charger", "C7", "wipes the old phone"],
    ["run C7 to install the app with your iPad unlocked", "C7", "installs the app"],
    ["run C7 and paste the code in this chat", "C7", "prints the code"],
    ["run C7 or answer Q12", "C7", "prints the code"],
    ["run C19 (removes 40 GB of old builds)", "C19", "deletes the leftover folder"],
    ["make the token, then run C4", "C4", "store the token"],
    ["chạy C3 rồi khởi động lại điện thoại", "C3", "xóa thư mục thừa"],
    [
      "chọn cách 1 (Khánh gửi form, nộp file CSV trước tối 24/12) hoặc cách 2 (chạy C3). Chuyển tin nhắn ở trên cho Khánh.",
      "C3",
      "trả mã về bản có ghi rõ (chỉ chạy nếu bạn chọn cách 2)",
    ],
  ])("the whole sentence: %s", (text, label, title) => {
    expect(added(text, label, title)).toBe(text);
  });

  test.each([
    // The owner's own card (2026-12-24).
    [
      "Run C7 when the iPad is next to you, so it can install the app.",
      "Run C7 when the iPad is next to you.",
    ],
    [
      "run C7 with your iPad unlocked so that the app installs and you can test both pens",
      "run C7 with your iPad unlocked",
    ],
  ])("the condition without its reason: %s", (text, shown) => {
    const title = "Lets your iPad install the Bible app, so you can try the Apple Pencil page";
    expect(added(text, "C7", title)).toBe(shown);
    expect(added(text, "C7", "")).toBe(text);
  });

  test.each([
    "run C7 when the iPad is near, so it can install the app, then open it",
    "run C7 when the iPad is near, so it can install the app. Restart the phone",
    "run C7 when the iPad is near, so the app installs, open it",
    "run C7 when the iPad is near, so keep it unlocked",
    "run C7 when you have done so on the iPad",
  ])("the whole sentence when its end may hold a step: %s", (text) => {
    expect(added(text, "C7", "installs the app")).toBe(text);
  });

  // The owner's own item (2026-12-24), which said the deleting twice.
  const EMAIL = "send the code-link email to Dr. Dwight from Outlook Drafts";
  const DELETES =
    "deletes the spare copy of your school sign-in that the recorder left on the Omen";

  test("the other job alone, when the title says the rest", () => {
    const text = `${EMAIL}, and run C21 (earlier message) to delete the spare copy of your school sign-in.`;
    expect(added(text, "C21", DELETES)).toBe(EMAIL);
    expect(added(`${EMAIL} and run C21`, "C21", "")).toBe(EMAIL);
  });

  test.each([
    `${EMAIL}, and run C21 when the recorder is off`,
    `${EMAIL}, and run C21 (close Chrome first)`,
    `${EMAIL}, and run C21, then restart the recorder`,
    `${EMAIL}, and run C21 or C22`,
  ])("the whole sentence when the run holds more: %s", (text) => {
    expect(added(text, "C21", DELETES)).toBe(text);
  });

  test("the reason stays when the agent gave the command no words", () => {
    expect(added("run C5 so the app starts", "C5", "")).toBe("run C5 so the app starts");
    expect(added("run C5", "C5", "")).toBeNull();
  });
});

describe("todoSentence", () => {
  const titled = command("C7", "echo a", { title: "installs the app" });

  const sentence = (text: string, steps: CommandStep[], skipped?: string[]) =>
    todoSentence({ text, skipped }, steps);

  test("goes when the title of the one command says it, and else starts with a capital", () => {
    expect(sentence("run C7 to install the app", commandSteps([titled]))).toBeNull();
    expect(sentence("run C7, then restart it", commandSteps([titled]))).toBe(
      "Run C7, then restart it",
    );
  });

  test("is the job that is left once he skipped the command", () => {
    const skipped = ["C7"];
    expect(sentence("pay the bill, and run C7 (above) to open it", [], skipped)).toBe(
      "Pay the bill",
    );
    // The job after the command makes no sense alone.
    const whole = "Pay the bill, and run C7, then restart it";
    expect(sentence(whole, [], skipped)).toBe(whole);
    expect(sentence("run C7, then restart it", [], skipped)).toBe("Run C7, then restart it");
  });

  test("stays with several commands, with none, and with a host older than titles", () => {
    const both = commandSteps([titled, command("C8", "echo b", { title: "restarts it" })]);
    expect(sentence("run C7 and C8", both)).toBe("Run C7 and C8");
    expect(sentence("pay the bill", [])).toBe("Pay the bill");
    expect(sentence("run C5", commandSteps([command("C5", "echo a")]))).toBe("Run C5");
  });
});

describe("pendingCommands", () => {
  test("lists each C-number once, in order, without the steps he ran", () => {
    const pending = pendingCommands([
      todo("pay"),
      todo("both", [command("C4", "echo a", { ranAt: RAN }), command("C5", "echo b")]),
      todo("again", [command("C5", "echo b"), command("C6", "echo c", { title: "says c" })]),
    ]);
    expect(pending.map((entry) => entry.label)).toEqual(["C5", "C6"]);
    expect(pending.map(commandName)).toEqual(["C5", "says c"]);
  });
});
