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
const CHAT_URL = /^https:\/\/(?:www\.)?instagram\.com\/direct\/t\/\d+/;

const open = (headless) =>
  chromium.launchPersistentContext(profileDir, {
    channel: browser,
    chromiumSandbox: true,
    headless,
    // A visible window follows its real size, so buttons are not cut off.
    ...(headless ? {} : { viewport: null, args: ['--start-maximized'] }),
  });

const hasBox = (page) =>
  page.locator(BOX).last().waitFor({ timeout: 30000 }).then(() => true, () => false);

async function setup(rl, target) {
  const ctx = await open(false);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(target || 'https://www.instagram.com/direct/inbox/');
  console.log('Log in to Instagram in the ' + browserName + ' window, then open the chat you want.');
  let url = '';
  while (!url) {
    await rl.question('Press Enter here when the chat is open... ');
    const chat = ctx.pages().find((p) => CHAT_URL.test(p.url()));
    if (chat && (await hasBox(chat))) url = chat.url();
    else console.log('No chat is open yet. Open it in the ' + browserName + ' window.');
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
  if (await hasBox(page)) return { ctx, page, box };
  await ctx.close();
  return null;
}

async function send(page, box, message) {
  await box.click({ timeout: 10000 });
  // Clear leftovers so an earlier unsent message is not joined to this one.
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(message);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  return (await box.innerText()).trim() === '';
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--chrome');
  const link = args.find((arg) => CHAT_URL.test(arg));
  // Stop on a bad link instead of silently sending to the previous chat.
  const unknown = args.find((arg) => arg !== '--setup' && arg !== link);
  if (unknown) throw new Error('Not a chat link or option: ' + unknown);

  fs.mkdirSync(dataDir, { recursive: true });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  if (link) fs.writeFileSync(chatFile, link);
  let url = fs.existsSync(chatFile) ? fs.readFileSync(chatFile, 'utf8').trim() : '';
  if (args.includes('--setup') || !CHAT_URL.test(url)) url = await setup(rl, link);

  console.log('Opening the chat in the background...');
  let chat = await openChat(url);
  if (!chat) {
    url = await setup(rl, url);
    chat = await openChat(url);
  }
  if (!chat) {
    console.log('Message box not found in the background browser.');
    rl.close();
    return;
  }
  const { ctx, page, box } = chat;
  try {
    console.log('Ready. Chat: ' + url);
    for (;;) {
      const message = await rl.question('Message (empty = exit): ');
      if (!message.trim()) break;
      try {
        const sent = await send(page, box, message);
        console.log(sent ? 'Sent.' : 'Not sent: the text is still in the box.');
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
