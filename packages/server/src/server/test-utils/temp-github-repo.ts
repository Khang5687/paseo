// Single namespace for temporary GitHub repos created by Paseo tests.
// Bulk cleanup relies on this prefix being unmistakable — never reuse `paseo-`
// (collides with real repos like `paseo`, `paseo-website`).
export const TEMP_GITHUB_REPO_PREFIX = "paseotmp-";

/**
 * Whether a test may create repos on GitHub. They land on the account `gh` is logged in to, and stay
 * there when its token may not delete repos, so a login alone never says yes: the person who runs the
 * test does. `github-fixtures.ts` in the app's e2e helpers reads the same variable.
 */
export function mayCreateGithubRepos(): boolean {
  return process.env.PASEO_TEST_GITHUB_REPOS === "1";
}

export function createTempGithubRepoName(category: string): string {
  if (!mayCreateGithubRepos()) {
    throw new Error("Set PASEO_TEST_GITHUB_REPOS=1 to let tests create real GitHub repos");
  }
  const rand = Math.random().toString(16).slice(2, 8);
  return `${TEMP_GITHUB_REPO_PREFIX}${category}-${Date.now()}-${rand}`;
}
