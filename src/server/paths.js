import path from "node:path";

function implementationFor(value) {
  return path.win32.isAbsolute(value) ? path.win32 : path;
}

export function isPathInside(root, candidate) {
  if (typeof root !== "string" || typeof candidate !== "string") return false;

  const pathImpl = implementationFor(root);
  if (!pathImpl.isAbsolute(root) || !pathImpl.isAbsolute(candidate)) return false;

  const resolvedRoot = pathImpl.resolve(root);
  const resolvedCandidate = pathImpl.resolve(candidate);
  const normalize = pathImpl === path.win32 ? (value) => value.toLowerCase() : (value) => value;
  const relative = pathImpl.relative(normalize(resolvedRoot), normalize(resolvedCandidate));

  return relative === "" || (!relative.startsWith(`..${pathImpl.sep}`) && relative !== ".." && !pathImpl.isAbsolute(relative));
}

