const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');

// The login session lives outside this folder so it is not shared by accident.
// Each browser keeps its own login and chat link.
const useChrome = process.argv.includes('--chrome');
const browser = useChrome ? 'chrome' : 'msedge';
const browserName = useChrome ? 'Chrome' : 'Edge';
const dataDir = path.join(process.env.LOCALAPPDATA, useChrome ? 'ig-cmd-chrome' : 'ig-cmd');
const profileDir = path.join(dataDir, 'profile');
const chatFile = path.join(dataDir, 'chat.txt');
const BOX = 'div[role="textbox"][contenteditable="true"]';
const CHAT_URL = /^https:\/\/www\.instagram\.com\/direct\/t\//;

const open = (headless) =>
  chromium.launchPersistentContext(profileDir, {
    channel: browser,
    chromiumSandbox: true,
    headless,
    // A visible window follows its real size, so buttons are not cut off.
    ...(headless ? {} : { viewport: null, args: ['--start-maximized'] }),
  });

async function setup(rl, target) {
  const ctx = await open(false);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(target || 'https://www.instagram.com/direct/inbox/');
  console.log('Log in to Instagram in the ' + browserName + ' window' + (target ? '.' : ', then open the chat you want.'));
  let url = '';
  while (!url) {
    await rl.question('Press Enter here when you are done... ');
    if (target) {
      await page.goto(target);
      const ok = await page.locator(BOX).last().waitFor({ timeout: 30000 }).then(() => true, () => false);
      if (ok) url = target;
      else console.log('The chat did not open. Check that you are logged in.');
    } else {
      const found = ctx.pages().find((p) => CHAT_URL.test(p.url()));
      if (found) url = found.url();
      else console.log('No chat is open yet.');
    }
  }
  fs.writeFileSync(chatFile, url);
  await ctx.close();
  return url;
}

async function openChat(url) {
  const ctx = await open(true);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(url);
  const box = page.locator(BOX).last();
  const ok = await box.waitFor({ timeout: 30000 }).then(() => true, () => false);
  if (ok) return { ctx, page, box };
  await ctx.close();
  return null;
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  const link = process.argv.slice(2).find((arg) => CHAT_URL.test(arg));
  if (link) fs.writeFileSync(chatFile, link);
  let url = fs.existsSync(chatFile) ? fs.readFileSync(chatFile, 'utf8').trim() : '';
  if (process.argv.includes('--setup') || !CHAT_URL.test(url)) url = await setup(rl);

  console.log('Opening the chat in the background...');
  let chat = await openChat(url);
  if (!chat) {
    await setup(rl, url);
    chat = await openChat(url);
  }
  if (!chat) {
    console.log('Message box not found in the background browser.');
    rl.close();
    return;
  }
  const { ctx, page, box } = chat;
  try {
    console.log('Ready.');
    for (;;) {
      const message = await rl.question('Message (empty = exit): ');
      if (!message) break;
      try {
        await box.click({ timeout: 10000 });
        await page.keyboard.insertText(message);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(1500);
        const left = (await box.innerText()).trim();
        console.log(left ? 'Not sent: the text is still in the box.' : 'Sent.');
      } catch (err) {
        console.log('Not sent: ' + err.message.split('\n')[0]);
      }
    }
  } finally {
    await ctx.close();
    rl.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
