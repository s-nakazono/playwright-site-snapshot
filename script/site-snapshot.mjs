#!/usr/bin/env node
/**
 * site-snapshot.mjs
 *
 * 指定したサイトを巡回し、各ページのHTMLとスクリーンショットを保存する。
 * 環境間（移設前/移設後、ステージング/本番など）でHTMLを比較するための取得ツール。
 * 自分が管理している、または検証の許可を得ているサイトに対してのみ使用すること。
 *
 * 使い方:
 *   node site-snapshot.mjs <start-url> [options]
 *
 * 例:
 *   node site-snapshot.mjs https://staging.example.com/ --label staging \
 *     --url-rewrite=staging.example.com=www.example.com
 *   node site-snapshot.mjs https://www.example.com/ --label production
 *   diff -rq <stagingの出力>/html <productionの出力>/html
 *
 * 前提:
 *   npm i playwright            (文字コードをUTF-8以外にする場合は iconv-lite も)
 *   npx playwright install chromium
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = `
Usage: node site-snapshot.mjs <start-url> [options]

  --label <name>            出力ディレクトリ名に付けるラベル (default: default)
  --out <dir>               出力先。既存ディレクトリを指定すると続きから再開する
  --scope <prefix>          巡回対象のURL接頭辞 (複数指定可。default: 開始URLのオリジン)
  --logout-url <prefix>     踏まないURL接頭辞 (複数指定可)
  --login-url <prefix>      ログインページのURL接頭辞
  --user-selector <css>     ログインID入力欄のセレクタ
  --password-selector <css> パスワード入力欄のセレクタ
  --submit-selector <css>   ログインボタンのセレクタ
                            (認証情報は環境変数 SNAPSHOT_USERNAME / SNAPSHOT_PASSWORD)
  --url-rewrite=<from>=<to> ファイル名を作るときだけURLの文字列を置換する (複数指定可)
                            環境ごとに異なるホスト名を揃え、同名ファイルで比較できるようにする
  --encoding <name>         HTMLの保存時の文字コード (default: utf-8。例: shift_jis)
  --keep-urls               href/srcの値を伏せ字にせず、そのまま保存する
  --no-screenshot           スクリーンショットを保存しない
  --max-pages <n>           保存するページ数の上限 (default: 0 = 無制限)
  --delay <ms>              ページ間の待機時間 (default: 0)
  --retries <n>             取得失敗時のリトライ回数 (default: 3)
  --timeout <ms>            ページ読み込みのタイムアウト。0で無制限 (default: 30000)
  --help                    このメッセージを表示
`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** URLを正規化する。http(s)以外とパース不能なものはnull。フラグメントは除く。 */
function normalizeUrl(href) {
  try {
    const u = new URL(href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/** yyMMddHHmm形式のタイムスタンプ */
function timestamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes())
  );
}

/**
 * URLからファイル名のもとを作る。
 * スキームを除き、rewriteで指定された置換を適用したうえで、英数字以外を_にする。
 */
function toFileStem(url, rewrites, maxLength = 244) {
  let s = url.replace(/^https?:\/\//i, '');
  for (const [from, to] of rewrites) s = s.split(from).join(to);
  return s.replace(/[^a-z0-9]/gi, '_').substring(0, maxLength);
}

/** href / src の値を伏せ字にする（変わりやすい画像・広告URLによる差分を減らす） */
function maskUrls(html) {
  return html
    .replace(/href\s*=\s*["']([^"']*)["']/gi, 'href="*replaced*"')
    .replace(/src\s*=\s*["']([^"']*)["']/gi, 'src="*replaced*"');
}

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function gotoWithRetry(page, url, { retries, timeout }) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await page.goto(url, { waitUntil: 'load', timeout });
    } catch (err) {
      if (attempt >= retries) throw err;
      await sleep(1000); // ERR_EMPTY_RESPONSE などの一時的な失敗に備える
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      label: { type: 'string', default: 'default' },
      out: { type: 'string' },
      scope: { type: 'string', multiple: true },
      'logout-url': { type: 'string', multiple: true },
      'login-url': { type: 'string' },
      'user-selector': { type: 'string' },
      'password-selector': { type: 'string' },
      'submit-selector': { type: 'string' },
      'url-rewrite': { type: 'string', multiple: true },
      encoding: { type: 'string', default: 'utf-8' },
      'keep-urls': { type: 'boolean', default: false },
      'no-screenshot': { type: 'boolean', default: false },
      'max-pages': { type: 'string', default: '0' },
      delay: { type: 'string', default: '0' },
      retries: { type: 'string', default: '3' },
      timeout: { type: 'string', default: '30000' },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(USAGE);
    return;
  }

  const startUrl = normalizeUrl(positionals[0]);
  if (!startUrl) {
    console.error(`開始URLが不正です: ${positionals[0]}`);
    process.exitCode = 2;
    return;
  }

  /* ---- 設定 ---- */
  const origin = new URL(startUrl).origin;
  const scopes = values.scope?.length ? values.scope : [`${origin}/`];
  const logoutUrls = values['logout-url'] ?? [];
  const loginUrl = values['login-url'];
  const rewrites = (values['url-rewrite'] ?? []).map((pair) => {
    const idx = pair.indexOf('=');
    if (idx < 0) throw new Error(`--url-rewrite は <from>=<to> 形式で指定してください: ${pair}`);
    return [pair.slice(0, idx), pair.slice(idx + 1)];
  });
  const maxPages = Number(values['max-pages']);
  const delay = Number(values.delay);
  const retries = Number(values.retries);
  const timeout = Number(values.timeout);
  const username = process.env.SNAPSHOT_USERNAME;
  const password = process.env.SNAPSHOT_PASSWORD;

  if (loginUrl) {
    const missing = ['user-selector', 'password-selector', 'submit-selector'].filter((k) => !values[k]);
    if (missing.length) {
      console.error(`--login-url を使う場合は次の指定が必要です: ${missing.map((k) => `--${k}`).join(', ')}`);
      process.exitCode = 2;
      return;
    }
    if (!username || !password) {
      console.error('環境変数 SNAPSHOT_USERNAME / SNAPSHOT_PASSWORD を設定してください。');
      process.exitCode = 2;
      return;
    }
  }

  /* ---- 文字コード ---- */
  let iconv = null;
  if (!/^utf-?8$/i.test(values.encoding)) {
    try {
      iconv = (await import('iconv-lite')).default;
    } catch {
      console.error('UTF-8以外で保存するには iconv-lite が必要です: npm i iconv-lite');
      process.exitCode = 2;
      return;
    }
  }

  /* ---- 保存先ディレクトリ ---- */
  const host = new URL(startUrl).host.replace(/[^a-z0-9.-]/gi, '_');
  const outDir = values.out ?? `${host}_${timestamp()}_${values.label}`;
  const htmlDir = path.join(outDir, 'html');
  const shotDir = path.join(outDir, 'screenshot');
  fs.mkdirSync(htmlDir, { recursive: true });
  fs.mkdirSync(shotDir, { recursive: true });
  console.log(`出力先: ${outDir}`);

  /* ---- 再開用の状態（訪問済みURL・待ち行列） ---- */
  const visitedFile = path.join(outDir, 'visitedUrls.txt');
  const queueFile = path.join(outDir, 'urlQueue.txt');
  const failedFile = path.join(outDir, 'failedUrls.txt');
  const visited = new Set(readLines(visitedFile));
  const queue = [];
  const queued = new Set();
  const enqueue = (url, persist = true) => {
    if (queued.has(url)) return;
    queued.add(url);
    queue.push(url);
    if (persist) fs.appendFileSync(queueFile, `${url}\n`);
  };
  for (const url of readLines(queueFile)) enqueue(url, false);
  enqueue(startUrl);

  /* ---- 巡回 ---- */
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();

  let saved = 0;
  let failed = 0;
  try {
    while (queue.length > 0) {
      if (maxPages > 0 && saved >= maxPages) break;

      const currentUrl = queue.shift();
      if (visited.has(currentUrl)) continue;
      if (logoutUrls.some((prefix) => currentUrl.startsWith(prefix))) continue; // ログアウトは踏まない

      console.log(`currentUrl: ${currentUrl}`);
      visited.add(currentUrl);
      fs.appendFileSync(visitedFile, `${currentUrl}\n`);

      try {
        await gotoWithRetry(page, currentUrl, { retries, timeout });

        // ページ最上部へスクロール
        await page.evaluate(() => window.scrollTo(0, 0));

        // ログインページならログインする
        if (loginUrl && currentUrl.startsWith(loginUrl)) {
          try {
            await page.fill(values['user-selector'], username);
            await page.fill(values['password-selector'], password);
            await page.click(values['submit-selector']);
            await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
          } catch (err) {
            console.error('ログインエラー:', err.message);
          }
        }

        // HTMLを取得して保存
        let html = await page.content();
        if (!values['keep-urls']) html = maskUrls(html);
        const stem = toFileStem(currentUrl, rewrites);
        fs.writeFileSync(path.join(htmlDir, `${stem}.html`), iconv ? iconv.encode(html, values.encoding) : html);

        // スクリーンショットを取得
        if (!values['no-screenshot']) {
          await page.screenshot({ path: path.join(shotDir, `${stem}.jpg`), fullPage: true });
        }
        saved++;

        // リンクを収集し、対象範囲内のものを待ち行列へ
        const links = await page.$$eval('a', (anchors) => anchors.map((a) => a.href));
        for (const link of links) {
          const next = normalizeUrl(link);
          if (!next) continue;
          const inScope = scopes.some((prefix) => next.startsWith(prefix));
          const isLogin = loginUrl && next.startsWith(loginUrl);
          if (inScope || isLogin) enqueue(next);
        }
      } catch (err) {
        // 1ページの失敗で全体を止めず、記録して続行する
        failed++;
        const reason = String(err.message).split('\n')[0];
        console.error(`  failed: ${reason}`);
        fs.appendFileSync(failedFile, `${currentUrl}\t${reason}\n`);
      }

      if (delay > 0) await sleep(delay);
    }
  } finally {
    await browser.close();
  }

  console.log(`\n完了: 保存 ${saved} 件 / 失敗 ${failed} 件 -> ${outDir}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
