import type { i18n as I18n } from "i18next";

/**
 * Nearly every text in the app is a bare `t("key")`, and i18next finds and formats it again on each
 * render of each component. This keeps those answers until a language or a text changes. Calls with
 * options (counts, names) go through as before.
 */
export function rememberPlainTranslations(i18n: I18n): void {
  const getFixedT = i18n.getFixedT;
  const answersByScope = new Map<string, Map<string, string>>();
  let language = i18n.language;
  const forget = () => {
    for (const answers of answersByScope.values()) answers.clear();
  };
  i18n.store.on("added", forget);
  i18n.store.on("removed", forget);

  i18n.getFixedT = (...scope: Parameters<I18n["getFixedT"]>) => {
    const scopeKey = JSON.stringify(scope);
    const answers = answersByScope.get(scopeKey) ?? new Map<string, string>();
    answersByScope.set(scopeKey, answers);
    return new Proxy(getFixedT(...scope), {
      apply(translate, self, args: unknown[]) {
        const [key] = args;
        if (args.length !== 1 || typeof key !== "string") {
          return Reflect.apply(translate, self, args);
        }
        if (language !== i18n.language) {
          language = i18n.language;
          forget();
        }
        const known = answers.get(key);
        if (known !== undefined) return known;
        const answer: unknown = Reflect.apply(translate, self, args);
        if (typeof answer === "string") answers.set(key, answer);
        return answer;
      },
    });
  };
}
