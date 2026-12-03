/**
 * Tiny DOM helpers.
 *
 * Everything is created with `document.createElement` + `textContent`, never
 * with `innerHTML` on user-provided data: program text and tape symbols come
 * from the user, and the original jQuery version built them by string
 * concatenation (an XSS hazard the rewrite removes at the source).
 */

type Attrs = Record<string, string>;

/** A `Window` with the browser global constructors (`Node`, `Element`, …) attached. */
export type BrowserWindow = Window & typeof globalThis;

/**
 * Resolve the browsing context that owns `doc`. Falls back to the global
 * `window` for documents without a view (e.g. detached `DOMParser` documents),
 * which cannot host the interactive app anyway.
 */
export function windowFor(doc: Document): BrowserWindow {
  return doc.defaultView ?? window;
}

/** Resolve the document that owns a node (the node itself when it is a `Document`). */
export function ownerDocumentOf(node: Node): Document {
  return node.nodeType === 9 ? (node as Document) : (node.ownerDocument ?? document);
}

export function elIn<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Attrs = {},
  ...children: readonly (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  for (const child of children) {
    node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: readonly (Node | string)[]
): HTMLElementTagNameMap[K] {
  return elIn(document, tag, attrs, ...children);
}

/** Query an element that the app requires; fails loudly on broken markup. */
export function mustFind<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (found === null) throw new Error(`Required element not found: ${selector}`);
  return found;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Create a stroke-based decorative `<svg>` icon from `path` `d` strings (never `innerHTML`). */
export function svgIconIn(doc: Document, paths: readonly string[], size = 14): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('d', d);
    svg.append(path);
  }

  return svg;
}

export function svgIcon(paths: readonly string[], size = 14): SVGSVGElement {
  return svgIconIn(document, paths, size);
}

export interface DebouncedFn<A extends readonly unknown[]> {
  (...args: A): void;
  cancel(): void;
}

/** A debounced version of a function (trailing edge only) with cancellation support. */
export function debounce<A extends readonly unknown[]>(
  fn: (...args: A) => void,
  delay: number,
  view: BrowserWindow = window,
): DebouncedFn<A> {
  let timer: number | undefined;
  const wrapped = (...args: A): void => {
    if (timer !== undefined) view.clearTimeout(timer);
    timer = view.setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, delay);
  };
  wrapped.cancel = (): void => {
    if (timer !== undefined) {
      view.clearTimeout(timer);
      timer = undefined;
    }
  };
  return wrapped;
}
