import { expect, test } from '@playwright/test';
import { expectRain, lines, rainView, run } from './helpers';

test.describe('terminal', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/?lite');
    await expect(lines(page)).toContainText('alxnko@nitro', { timeout: 5000 });
  });

  test('type anywhere lands in the prompt', async ({ page }) => {
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await page.keyboard.type('whoami');
    await expect(page.locator('#term-input')).toHaveValue('whoami');
    await page.keyboard.press('Enter');
    await expect(lines(page)).toContainText('[alxnko@nitro ~]$ whoami');
  });

  test('decorative art and the matrix overlay stay out of the screen reader log', async ({ page }) => {
    await run(page, 'fastfetch');
    await expect(lines(page)).toContainText('tech lead');
    // the cat mark's block art is aria-hidden; the facts beside it are not
    expect(await page.locator('#term-lines [aria-hidden="true"]').count()).toBeGreaterThan(5);
    await expect(page.locator('#term-lines').getByText('tech lead').last()).not.toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('#term-overlay')).toHaveAttribute('aria-hidden', 'true');
  });

  test('cmatrix rains on the visible screen; typing is swallowed, ctrl+c stops it', async ({ page }) => {
    await expectRain(page);
  });

  test('cmatrix has no time limit (still raining after 9 s) and q quits it', async ({ page }) => {
    test.setTimeout(60_000);
    await run(page, 'cmatrix');
    await expect(page.locator('#term-lines')).toContainText('cmatrix running, press ctrl+c to stop'); // for screen readers
    await page.waitForTimeout(9000);
    const a = (await rainView(page)).text;
    await page.waitForTimeout(400);
    const v = await rainView(page);
    expect(v.shown).toBe(true);
    expect(v.text).not.toBe(a); // still animating
    await page.keyboard.press('q');
    await expect(page.locator('#term-overlay')).toBeHidden();
    await run(page, 'echo $?');
    await expect(page.locator('#term-lines .ln').last()).toHaveText('0');
  });

  test('cmatrix under reduced motion: one still frame until ctrl+c', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await run(page, 'fastfetch');
    await run(page, 'cmatrix');
    await expect.poll(async () => (await rainView(page)).shown).toBe(true);
    const v = await rainView(page);
    expect(v.covers).toBe(true);
    expect(v.text.replace(/\s/g, '').length).toBeGreaterThan(200);
    await page.waitForTimeout(3000);
    expect((await rainView(page)).text).toBe(v.text); // still, and still there
    await page.keyboard.press('Control+c');
    await expect(page.locator('#term-overlay')).toBeHidden();
  });

  test('cmatrix --both on the page covers the contacts; ctrl+c clears both', async ({ page }) => {
    await run(page, 'cmatrix --both -C cyan');
    const rain = page.locator('#contacts-rain');
    await expect(rain).toBeVisible();
    await expect(rain).toHaveAttribute('aria-hidden', 'true');
    const [c, r] = await Promise.all([page.locator('#contacts').boundingBox(), rain.boundingBox()]);
    expect(Math.abs(c!.width - r!.width)).toBeLessThan(2);
    expect(Math.abs(c!.height - r!.height)).toBeLessThan(2);
    await expect.poll(async () => ((await rain.textContent()) ?? '').replace(/\s/g, '').length).toBeGreaterThan(50);
    expect(await rain.locator('.c-cyan').count()).toBeGreaterThan(0);
    expect(await page.locator('#contacts ul').evaluate((e) => (e as HTMLElement).inert)).toBe(true); // no tabbing to hidden links
    await page.keyboard.press('Control+c');
    await expect(rain).toBeHidden();
    await expect(page.locator('#term-overlay')).toBeHidden();
    expect(await page.locator('#contacts ul').evaluate((e) => (e as HTMLElement).inert)).toBe(false);
  });

  test('suggestions come before the prompt on screen, in the DOM and for Tab', async ({ page }) => {
    const chip = page.locator('#term-chips .chip').last();
    const input = page.locator('#term-input');
    expect((await chip.boundingBox())!.y).toBeLessThan((await input.boundingBox())!.y);
    await input.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(chip).toBeFocused();
  });

  test('page view: no tour chip, a short tour, and ctrl+c from anywhere stops a job', async ({ page }) => {
    await expect(page.locator('#term-chips .chip')).toHaveText(['Aboutwhoami', 'Say meowmeow', 'Helphelp']); // the plain chips, never tour here
    await run(page, 'tour');
    await expect(lines(page)).toContainText('alxnko.dev/?3d');
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false');
    await run(page, 'pacman -Syu');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+c');
    await expect(lines(page)).toContainText('^C');
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false');
    await expect(lines(page)).not.toContainText('there is nothing to do');
  });

  test('the autologin fastfetch is not in the history', async ({ page }) => {
    await run(page, 'history');
    await expect(lines(page).locator('.ln').last()).toHaveText(/^\s+1\s+history$/);
  });

  test('the ^C key stops a running command with a tap or click', async ({ page }) => {
    await run(page, 'cmatrix');
    const intr = page.locator('#intr');
    await expect(intr).toBeVisible(); // after its short delay
    const box = (await intr.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    // a tap on the rain points at it instead of popping up a keyboard
    await page.locator('#term-overlay').click();
    await expect(intr).toHaveClass(/nudge/);
    await expect(page.locator('#term-input')).not.toBeFocused();
    await intr.click();
    await expect(page.locator('#term-overlay')).toBeHidden();
    await expect(intr).toBeHidden();
  });

  test('friendly but real: phrases, clickable help, fixed errors', async ({ page }) => {
    await run(page, 'who are you?');
    await expect(lines(page)).toContainText('# whoami -v');
    await expect(lines(page)).toContainText('tech lead · Kyrgyzstan');
    await run(page, 'help');
    await page.locator('#term-lines button.run', { hasText: 'contacts' }).last().click();
    await expect(lines(page)).toContainText('short links: alxnko.dev/gh');
    await run(page, 'grep x nope');
    await expect(lines(page)).toContainText('grep: nope: No such file or directory');
    await expect(lines(page).locator('.ln').last()).not.toContainText('usage');
    await run(page, 'pacman -h');
    await expect(lines(page)).toContainText('usage:  pacman <operation>');
    // chips follow: completions while typing
    await page.locator('#term-input').fill('fastf');
    await page.locator('#term-chips .chip', { hasText: 'fastfetch' }).click();
    await expect(page.locator('#term-input')).toHaveValue('fastfetch ');
  });

  test('block-art lines stay on the monospace grid (our font draws the blocks)', async ({ page }) => {
    await run(page, 'fastfetch');
    await expect(lines(page)).toContainText('tech lead');
    await page.evaluate(() => document.fonts.ready);
    // the block characters come from our JetBrains Mono subset, not a system fallback
    // (both projects run Chromium: WebKit/iOS font matching is not covered here)
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('#term-lines [aria-hidden="true"]')].find((e) => /[█▀▄]/.test(e.textContent ?? ''));
      el?.setAttribute('data-probe', '');
    });
    await expect(page.locator('#term-lines [data-probe]')).toHaveCount(1);
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#term-lines [data-probe]' });
    await cdp.send('CSS.enable');
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.map((f: { familyName: string }) => f.familyName)).toEqual(['JetBrains Mono']);
    // and every art span is exactly one cell per character
    const off = await page.evaluate(() => {
      // the cell is measured inside the art's own line: phones set art lines smaller to keep the mark whole
      return [...document.querySelectorAll('#term-lines [aria-hidden="true"]')]
        .map((e) => {
          const probe = document.createElement('span'); probe.textContent = 'x'.repeat(20);
          e.parentElement!.append(probe);
          const cell = probe.getBoundingClientRect().width / 20; probe.remove();
          return Math.abs(e.getBoundingClientRect().width - cell * (e.textContent ?? '').length);
        })
        .reduce((m, d) => Math.max(m, d), 0);
    });
    expect(off).toBeLessThan(0.5);
  });

  test('Russian replies are drawn by JetBrains Mono too', async ({ page }) => {
    await run(page, 'echo мяу');
    await expect(lines(page)).toContainText('мяу');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => [...document.querySelectorAll('#term-lines .ln')].reverse().find((e) => e.textContent === 'мяу')?.setAttribute('data-probe', ''));
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#term-lines [data-probe]' });
    await cdp.send('CSS.enable');
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.map((f: { familyName: string }) => f.familyName)).toEqual(['JetBrains Mono']);
  });

  test('filesystem, pipes and did-you-mean', async ({ page }) => {
    await run(page, 'ls ~/monitor | grep git');
    await expect(lines(page)).toContainText('github.lnk');
    await run(page, 'claer');
    await expect(lines(page)).toContainText("did you mean 'clear'?");
  });

  test('history, tab completion, ctrl+l', async ({ page }) => {
    const input = page.locator('#term-input');
    await run(page, 'echo one');
    await input.press('ArrowUp');
    await expect(input).toHaveValue('echo one');
    await input.fill('fastf');
    await input.press('Tab');
    await expect(input).toHaveValue('fastfetch ');
    await input.fill('');
    await input.press('Control+l');
    await expect(lines(page)).not.toContainText('echo one');
  });

  test('links are allowlisted and safe', async ({ page }) => {
    await run(page, 'ls monitor');
    await run(page, 'fastfetch');
    const hrefs = await page.locator('#term-lines a').evaluateAll((as) => as.map((a) => [a.getAttribute('href'), a.getAttribute('rel')]));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const [href, rel] of hrefs) {
      expect(href).toMatch(/^(https:\/\/(github\.com|t\.me|linkedin\.com|instagram\.com)\/|mailto:contact@alxnko\.dev$)/);
      expect(rel).toContain('noopener');
    }
  });

  test('output never renders markup', async ({ page }) => {
    await run(page, 'echo <img src=x onerror=alert(1)>');
    await expect(lines(page)).toContainText('<img src=x onerror=alert(1)>');
    expect(await page.locator('#term-lines img').count()).toBe(0);
  });

  test('ctrl+c interrupts a running command', async ({ page }) => {
    const input = page.locator('#term-input');
    await input.fill('pacman -Syu');
    await input.press('Enter');
    await input.press('Control+c');
    await expect(lines(page)).toContainText('^C');
  });
});

test.describe('terminal: Enter while busy queues the line (a real tty\'s typeahead)', () => {
  test('typing whoami and pressing Enter immediately after load needs no second Enter', async ({ page }) => {
    // No wait for the prompt: this races the autologin (fastfetch) on purpose. Enter, wherever
    // it lands (the boot log, or busy while fastfetch runs), submits or queues "whoami" -
    // Shell.run() never clobbers a concurrently-typed draft, so this is deterministic: no retry.
    await page.goto('/?lite');
    const input = page.locator('#term-input');
    await input.focus();
    await input.fill('whoami');
    await input.press('Enter');
    await expect
      .poll(() => page.locator('#term-lines').innerText(), { timeout: 15_000 })
      .toMatch(/whoami\nalxnko/);
  });

  test('a line queued while pacman runs shows muted with a "queued" hint, then runs once it finishes', async ({ page }) => {
    await page.goto('/?lite');
    await expect(lines(page)).toContainText('alxnko@nitro', { timeout: 15_000 });
    const input = page.locator('#term-input');
    await input.focus();
    await input.fill('pacman -Syu; pacman -Syu'); // a longer busy window: room to act under load
    await input.press('Enter');
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'true');
    await input.fill('whoami');
    await input.press('Enter'); // pacman is still busy: queued, not run
    await expect(page.locator('#term-mirror')).toHaveClass(/queued/);
    await expect(input).toHaveValue(''); // cleared, like a normal submit
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false', { timeout: 5000 });
    await expect(lines(page)).toContainText('[alxnko@nitro ~]$ whoami');
    await expect(page.locator('#term-lines .ln').last()).toHaveText('alxnko');
  });

  test('ctrl+c while a line is queued drops it, like a real terminal drops typeahead after ^C', async ({ page }) => {
    await page.goto('/?lite');
    await expect(lines(page)).toContainText('alxnko@nitro', { timeout: 15_000 });
    const input = page.locator('#term-input');
    await input.focus();
    await input.fill('pacman -Syu; pacman -Syu'); // a longer busy window: room to act under load
    await input.press('Enter');
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'true');
    await input.fill('echo should-not-run');
    await input.press('Enter'); // queued
    await expect(page.locator('#term-mirror')).toHaveClass(/queued/);
    await page.keyboard.press('Control+c');
    await expect(lines(page)).toContainText('^C');
    await expect(page.locator('#term-form')).toHaveAttribute('data-busy', 'false');
    await expect(lines(page)).not.toContainText('should-not-run');
  });
});
