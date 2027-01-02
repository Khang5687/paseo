import { array, assert, constantFrom, property, string } from "fast-check";
import { fuzzyPolicyForToken, scoreMatch } from "@getpaseo/protocol/search/text-match";
import { expect, it } from "vitest";
import { typoAlternatives } from "./query.js";

it("offers every indexed word that scores as a typo, up to sixteen, in the list's order", () => {
  // Few letters, so that many words are near the term. "ж" splits a word for the typo match.
  const word = string({
    unit: constantFrom("a", "b", "c", "ж"),
    minLength: 4,
    maxLength: 11,
  });
  assert(
    property(word, array(word, { maxLength: 60 }), (term, words) => {
      const policy = fuzzyPolicyForToken(term);
      const near = words.filter(
        (candidate) =>
          candidate !== term && scoreMatch(term, candidate, { fuzzy: policy, subsequence: false }),
      );
      expect(typoAlternatives([term], () => words).get(term) ?? []).toEqual(near.slice(0, 16));
    }),
    { numRuns: 1000 },
  );
});
