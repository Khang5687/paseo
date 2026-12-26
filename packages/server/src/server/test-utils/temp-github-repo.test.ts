import { afterEach, expect, test, vi } from "vitest";
import { createTempGithubRepoName, mayCreateGithubRepos } from "./temp-github-repo.js";

afterEach(() => vi.unstubAllEnvs());

test("a test gets a name for a real GitHub repo only when the person who runs it asked", () => {
  for (const notAsked of [undefined, "", "0"]) {
    vi.stubEnv("PASEO_TEST_GITHUB_REPOS", notAsked);
    expect(mayCreateGithubRepos()).toBe(false);
    expect(() => createTempGithubRepoName("ship")).toThrow("PASEO_TEST_GITHUB_REPOS=1");
  }
  vi.stubEnv("PASEO_TEST_GITHUB_REPOS", "1");
  expect(mayCreateGithubRepos()).toBe(true);
  expect(createTempGithubRepoName("ship")).toMatch(/^paseotmp-ship-/);
});
