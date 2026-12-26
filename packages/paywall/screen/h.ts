// Makes elements. Everything a person typed goes in as text and never as HTML, so there is no way to put HTML in here.
type Child = Node | string | number | false | null | undefined;
type On = { [K in keyof HTMLElementEventMap]?: (e: HTMLElementEventMap[K]) => unknown };
interface Props {
  on?: On;
  /** Properties of the element, such as value or disabled. */
  is?: Record<string, unknown>;
  [attribute: string]: unknown;
}
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  const { on, is, ...attributes } = props;
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined && value !== false) e.setAttribute(name, value === true ? '' : String(value));
  Object.assign(e, is);
  for (const [name, f] of Object.entries(on ?? {})) e.addEventListener(name, f as EventListener);
  fill(e, ...children);
  return e;
} // biome-ignore format: long lines
export function fill(e: Element, ...children: Child[]) {
  e.replaceChildren(...children.filter((c) => c !== false && c !== null && c !== undefined).map((c) => (typeof c === 'number' ? String(c) : (c as Node | string))));
} // biome-ignore format: long lines
