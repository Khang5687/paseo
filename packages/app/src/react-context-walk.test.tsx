/**
 * @vitest-environment jsdom
 */
import {
  act,
  createContext,
  createElement,
  memo,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { useFormStatus } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// React runs patched (patches/react-dom+19.2.3.patch and patches/react-native+0.86.3.patch): a
// component that is skipped looks through its parents for a changed context only when one of them
// did change.

const Name = createContext("none");
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const Reader = memo(function Reader({ row }: { row: number }) {
  return <i>{`${useContext(Name)}${row} `}</i>;
});

it("does not look through the parents of every skipped row when no context changed", () => {
  let reads = 0;
  let grow = () => {};
  function List() {
    const [count, setCount] = useState(1);
    grow = () => setCount((value) => value + 1);
    const rows = Array.from({ length: 40 }, (_, row) => <Reader key={row} row={row} />);
    return (
      <>
        <b>{count}</b>
        {rows}
      </>
    );
  }
  const provider = (
    <Name.Provider value="name">
      <List />
    </Name.Provider>
  );
  const props = {
    children: provider.props.children,
    get value() {
      reads += 1;
      return "name";
    },
  };
  act(() => root.render({ ...provider, props }));

  reads = 0;
  act(() => grow());

  expect(container.querySelector("b")?.textContent).toBe("2");
  expect(reads).toBeLessThan(10);
});

it("still brings a changed context to readers behind skipped components", () => {
  const setters: Record<string, (value: string) => void> = {};
  function Holder({ id, children }: { id: string; children: ReactNode }) {
    const [value, setValue] = useState(id);
    setters[id] = setValue;
    return <Name.Provider value={value}>{children}</Name.Provider>;
  }
  const Skipped = memo(function Skipped({ row }: { row: number }) {
    return (
      <p>
        <Reader row={row} />
      </p>
    );
  });
  act(() =>
    root.render(
      <Holder id="a">
        <Skipped row={1} />
        <Holder id="b">
          <Skipped row={2} />
        </Holder>
        <Skipped row={3} />
      </Holder>,
    ),
  );
  expect(container.textContent).toBe("a1 b2 a3 ");

  act(() => setters.a("c"));
  expect(container.textContent).toBe("c1 b2 c3 ");

  act(() => setters.b("d"));
  expect(container.textContent).toBe("c1 d2 c3 ");

  act(() => {
    setters.a("e");
    setters.b("f");
  });
  expect(container.textContent).toBe("e1 f2 e3 ");
});

it("still tells a reader behind a skipped component that its form is being sent", async () => {
  function Status() {
    return <i>{useFormStatus().pending ? "pending" : "idle"}</i>;
  }
  const Skipped = memo(function Skipped() {
    return (
      <p>
        <Status />
      </p>
    );
  });
  function Form({ send }: { send: () => Promise<void> }) {
    return (
      <form action={send}>
        <Skipped />
      </form>
    );
  }
  const sent = Promise.withResolvers<void>();
  const element = createElement(Form, { send: () => sent.promise });
  act(() => root.render(element));
  expect(container.textContent).toBe("idle");

  await act(async () => container.querySelector("form")?.requestSubmit());
  expect(container.textContent).toBe("pending");

  await act(async () => sent.resolve());
  expect(container.textContent).toBe("idle");
});
