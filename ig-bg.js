const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createInterface } = require('readline/promises');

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

const isEmpty = (box) => box.evaluate((el) => !el.innerText.trim() && !el.querySelector('img'));

async function send(page, box, message) {
  await box.click({ timeout: 10000 });
  // Clear leftovers so an earlier unsent message is not joined to this one.
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(message);
  if (await isEmpty(box)) return false;
  await page.keyboard.press('Enter');
  // Instagram empties the box once it has taken the message.
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(100);
    if (await isEmpty(box)) return true;
  }
  return false;
}

// Returns the messages that appeared since the last call, or null if the chat is gone.
const readNew = (page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll('main [role="article"]')];
    const box = [...document.querySelectorAll('div[role="textbox"][contenteditable="true"]')].pop();
    if (!box) return null;
    const b = box.getBoundingClientRect();
    const middle = b.x + b.width / 2;
    // Small images are emoji, so their alt text belongs to the message.
    const textOf = (n) => {
      if (n.nodeType === 3) return n.data;
      if (n.nodeName === 'IMG') return n.width < 40 ? n.alt : '';
      if (n.nodeName === 'BR') return ' ';
      return [...n.childNodes].map(textOf).join('');
    };
    // Start after their newest message already read, so scrolled-in history is skipped.
    // Yours do not count: theirs can be placed above one you have just sent.
    let start = all.findLastIndex((el) => el.igSeen === 'theirs') + 1;
    if (!start) start = Math.max(0, all.findIndex((el) => el.igSeen));
    const found = [];
    for (const el of all.slice(start)) {
      if (el.igSeen) continue;
      const blocks = [...el.querySelectorAll('[dir="auto"]')].filter((e) => !e.parentElement.closest('[dir="auto"]'));
      const parts = blocks.map((e) => textOf(e).trim()).filter(Boolean);
      if (el.querySelector('video')) parts.push('[วิดีโอ]');
      else if (el.querySelector('audio')) parts.push('[เสียง]');
      else if ([...el.querySelectorAll('img')].some((img) => img.width >= 40)) parts.push('[รูป]');
      if (!parts.length) parts.push(...[...el.querySelectorAll('img')].map((img) => img.alt).filter(Boolean));
      if (!parts.length) {
        // It may still be loading, so give it a few reads before using a placeholder.
        el.igTries = (el.igTries || 0) + 1;
        if (el.igTries < 3) break;
        parts.push('[สื่อ]');
      }
      const r = el.getBoundingClientRect();
      const mine = r.x + r.width / 2 > middle;
      el.igSeen = mine ? 'mine' : 'theirs';
      // Drop control characters so a message cannot send commands to the terminal.
      found.push({ mine, text: parts.join(' / ').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ') });
    }
    return found;
  });

// Prints above the prompt without losing what is being typed.
function show(rl, line) {
  if (rl.closed) return console.log(line);
  const { rows } = rl.getCursorPos();
  if (rows) readline.moveCursor(process.stdout, 0, -rows);
  readline.cursorTo(process.stdout, 0);
  readline.clearScreenDown(process.stdout);
  console.log(line);
  rl.prompt(true);
}

async function chatLoop(rl, page, box) {
  await page.locator('main [role="article"]').first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1500);
  for (const m of ((await readNew(page)) || []).slice(-10)) console.log((m.mine ? 'เรา: ' : 'เขา: ') + m.text);
  console.log('Ready. Press Enter on an empty line to exit.');

  rl.setPrompt('> ');
  let reading = false;
  let failures = 0;
  const timer = setInterval(async () => {
    if (reading) return;
    reading = true;
    // One failed read can be a busy page. Many in a row means the chat is gone.
    const messages = await readNew(page).catch(() => null);
    failures = messages ? 0 : failures + 1;
    if (failures === 10 && !rl.closed) show(rl, 'Lost the chat page. Exit and run this again.');
    // Your own messages are already on screen as you typed them.
    for (const m of messages || []) if (!m.mine) show(rl, 'เขา: ' + m.text);
    reading = false;
  }, 1000);

  // Messages wait in line, so you can keep typing while one is being sent.
  let queue = Promise.resolve();
  let lastLine = 0;
  await new Promise((done) => {
    rl.on('close', done);
    rl.on('line', (message) => {
      // A blank line inside pasted text arrives at once and must not exit.
      const pasted = Date.now() - lastLine < 200;
      lastLine = Date.now();
      if (!message.trim()) return pasted ? undefined : rl.close();
      queue = queue.then(async () => {
        try {
          if (!(await send(page, box, message))) show(rl, 'Not sent: ' + message);
        } catch (err) {
          show(rl, 'Not sent: ' + message + ' (' + err.message.split('\n')[0] + ')');
        }
      });
      rl.prompt();
    });
    rl.prompt();
  });
  clearInterval(timer);
  await queue;
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== '--chrome');
  const link = args.find((arg) => CHAT_URL.test(arg));
  // Stop on a bad link instead of silently sending to the previous chat.
  const unknown = args.find((arg) => arg !== '--setup' && arg !== link);
  if (unknown) throw new Error('Not a chat link or option: ' + unknown);

  fs.mkdirSync(dataDir, { recursive: true });
  const rl = createInterface({ input: process.stdin, output: process.stdout });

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
    console.log('Chat: ' + url);
    await chatLoop(rl, page, box);
  } finally {
    await ctx.close();
    rl.close();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err.message);
    process.exit(1);
  },
);
