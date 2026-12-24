import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

type ShowPageFooter = (footer: ReactNode) => void;

const PageFooterContext = createContext<ShowPageFooter | null>(null);

export function PageFooterProvider({
  show,
  children,
}: {
  show: ShowPageFooter;
  children: ReactNode;
}) {
  return <PageFooterContext.Provider value={show}>{children}</PageFooterContext.Provider>;
}

/** Draws its children in the page's footer from anywhere in the page. Outside a page: in place. */
export function PageFooter({ children }: { children: ReactNode }) {
  const show = useContext(PageFooterContext);
  useLayoutEffect(() => show?.(children), [children, show]);
  useLayoutEffect(() => () => show?.(null), [show]);
  return show ? null : children;
}
