// One frame for every page (SHELL-001): the title's left edge, top offset and size are the same on every route, so
// moving between pages no longer shifts the content sideways (audit round 153). Two widths: "wide" for grids, the full
// width of the page; "narrow" for forms and reading pages, one column from the same left edge. Drawn by .page-shell and .page-title in
// styles.css; a page adds its own class for what is inside the frame, never for the frame.
import type { ComponentPropsWithoutRef, Ref } from "react";
import "./page-header.css";

type ShellProps = Omit<ComponentPropsWithoutRef<"div">, "ref"> & {
  width: "wide" | "narrow";
  /** The page's own element: a labelled <section> is a landmark, an <article> a document. */
  as?: "section" | "div" | "article";
  ref?: Ref<HTMLElement>;
};

export function PageShell({ width, as: Tag = "section", className, ...rest }: ShellProps) {
  const Frame = Tag as "div"; // one prop type for the three elements
  return <Frame data-page={width} className={className ? `page-shell ${className}` : "page-shell"} {...(rest as ComponentPropsWithoutRef<"div">)} />;
}

/** The page's name: the h1 the window title and arriving focus follow (lib/pageTitle). It takes no classes. */
export function PageTitle(props: Omit<ComponentPropsWithoutRef<"h1">, "className"> & { ref?: Ref<HTMLHeadingElement> }) {
  return <h1 className="page-title" {...props} />;
}

/** The title with the one sentence under it (SHELL-005): the distance between them is the same on every page that
 * uses this, instead of whatever each page's own spacing gave (4 to 16 px, audit round 155). */
export function PageHeader(props: Omit<ComponentPropsWithoutRef<"header">, "className">) {
  return <header className="page-header" {...props} />;
}

/** The sentence under the title: what the page is for. */
export function PageLede(props: Omit<ComponentPropsWithoutRef<"p">, "className">) {
  return <p className="page-lede" {...props} />;
}
