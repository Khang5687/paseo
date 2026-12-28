# Lab only: the jump keys spec writes down what had the focus, and when, if its last check fails.
import re
p = 'packages/app/e2e/browser/sidebar-jump-keys.spec.ts'
s = open(p).read()
a = '''      await openAgentRoute(page, plan);
      await expect(box).toBeVisible({ timeout: 30_000 });
      await composerLocator'''
assert s.count(a) == 1
s = s.replace(a, '''      await page.addInitScript(() => {
        const log: string[] = [];
        (window as unknown as { __focusLog: string[] }).__focusLog = log;
        const name = (node: EventTarget | null) =>
          node instanceof Element
            ? `${node.tagName}#${node.getAttribute("data-testid") ?? node.getAttribute("aria-label") ?? ""}`
            : String(node);
        for (const type of ["focusin", "focusout", "keydown", "pointerdown"]) {
          window.addEventListener(
            type,
            (event) =>
              log.push(
                `${Math.round(performance.now())} ${type} ${(event as KeyboardEvent).key ?? ""} ${name(event.target)} palette=${document.querySelector('[data-testid="command-center-panel"]') !== null}`,
              ),
            true,
          );
        }
      });
''' + a)
a = '''      await page.keyboard.press("Enter");
      await expect(box).toBeFocused();
    } finally {'''
assert s.count(a) == 1
s = s.replace(a, '''      await page.keyboard.press("Enter");
      try {
        await expect(box).toBeFocused();
      } catch (error) {
        await page.screenshot({ path: test.info().outputPath("no-focus.png") });
        const told = await page.evaluate(() => {
          const active = document.activeElement;
          return {
            now: Math.round(performance.now()),
            url: location.pathname,
            active: active?.outerHTML.slice(0, 300),
            palette: document.querySelector('[data-testid="command-center-panel"]') !== null,
            log: (window as unknown as { __focusLog: string[] }).__focusLog.slice(-45),
          };
        });
        console.log(`NOFOCUS ${JSON.stringify(told)}`);
        throw error;
      }
    } finally {''')
open(p, 'w').write(s)
