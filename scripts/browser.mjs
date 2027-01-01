// Headless, loopback only. No traces, screenshots, saved contexts or real messages.
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { relay } from '../relay.mjs';

const server = relay().listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch(process.env.CHROME_BIN ?
    {executablePath:process.env.CHROME_BIN} : {channel:'chrome'});
  const tabs = [];
  let external = false, pageError = false;
  for (const width of [1200, 390]) {
    const context = await browser.newContext({viewport:{width,height:800}, serviceWorkers:'block'});
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external = true;
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', () => { pageError = true; });
    await page.goto(origin);
    tabs.push(page);
  }
  const [host, guest] = tabs;
  await host.click('#start');
  await host.waitForSelector('#invite');
  assert.equal(await host.getAttribute('#invite','type'), 'password');
  await guest.fill('#code', await host.inputValue('#invite'));
  await guest.click('#accept');
  for (const page of tabs) await page.waitForSelector('#conversation');
  assert.ok(!(await host.inputValue('#invite')) && !(await guest.inputValue('#code')));
  for (const [sender, receiver, text] of [
    [host, guest, 'ಬೆಂಗಳೂರು · <strong>plain text</strong>'],
    [guest, host, '🪁'.repeat(512)]
  ]) {
    await sender.fill('#draft', text);
    await sender.click('#send');
    await receiver.waitForFunction(expected =>
      [...document.querySelectorAll('#log article:not(.mine) div')].some(el => el.textContent === expected), text);
    assert.equal(await receiver.locator('#log strong').count(),0);
  }
  await guest.click('#end');
  for (const page of tabs) {
    await page.waitForSelector('#home');
    assert.equal(await page.locator('#log article').count(),0);
    assert.ok(!(await page.inputValue('#draft')));
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0,0]);
    assert.deepEqual(await page.context().cookies(), []);
  }
  assert.equal(external, false);
  assert.equal(pageError, false);
  console.log('PASS Chromium', browser.version(), 'two isolated contexts, Unicode, maximum message, teardown and browser storage');
} finally {
  await browser?.close();
  server.close();
  server.closeAllConnections();
}
