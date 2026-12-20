import { expect, test as base } from "@playwright/test";

export { expect };

export const test = base.extend({
  browserErrors: [
    async ({ context, page }, use) => {
    const unexpected = [];
    const allowedConsolePatterns = [];
    let ignoreErrors = false;
    const watched = new WeakSet();

    function isAllowedConsole(text) {
      return allowedConsolePatterns.some((matcher) =>
        matcher instanceof RegExp ? matcher.test(text) : text.includes(matcher),
      );
    }

    function watchPage(browserPage) {
      if (watched.has(browserPage)) {
        return;
      }
      watched.add(browserPage);
      browserPage.on("console", (message) => {
        if (message.type() === "error" && !ignoreErrors) {
          const text = message.text();
          if (!isAllowedConsole(text)) {
            unexpected.push(`${browserPage.url()} console: ${text}`);
          }
        }
      });
      browserPage.on("pageerror", (error) => {
        if (!ignoreErrors) {
          unexpected.push(`${browserPage.url()} pageerror: ${error.message}`);
        }
      });
    }

    watchPage(page);
    context.on("page", watchPage);

    await use({
      setIgnoreErrors(value) {
        ignoreErrors = Boolean(value);
      },
      allowConsoleError(matcher) {
        allowedConsolePatterns.push(matcher);
      },
      clear() {
        unexpected.length = 0;
      },
    });

      expect(
        unexpected,
        `Unexpected browser console/page errors:\n${unexpected.join("\n")}`,
      ).toEqual([]);
    },
    { auto: true },
  ],
});
