export function distinctLines(text) {
  return new Set(text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean));
}

export function intersectSamples(first, second) {
  const secondItems = distinctLines(second);
  return [...distinctLines(first)].filter(item => secondItems.has(item));
}
