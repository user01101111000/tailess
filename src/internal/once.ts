/** `ask`, asked once for each path: what it answered is given again. */
export function once<T extends NonNullable<unknown>>(
  ask: (path: string) => T,
): (path: string) => T {
  const answers = new Map<string, T>();
  return (path) => {
    const answer = answers.get(path) ?? ask(path);
    answers.set(path, answer);
    return answer;
  };
}
