/** Looks up an element and checks its type, failing loudly if the markup changed. */
export function getElement<T extends Element>(
  selector: string,
  type: new () => T,
  root: ParentNode = document,
): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`Expected "${selector}" to be a ${type.name}`);
  }
  return element;
}
