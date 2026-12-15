# site-snapshot with Playwright

Playwrightでサイトを巡回し、全ページの **HTML** と **全画面スクリーンショット** を保存するツールです。
移設前後、ステージングと本番など、2つの環境の構造や見た目を比較するために作りました。Docker上で動かします。

## 内容物

| ファイル | 内容 |
|---|---|
| `Dockerfile` | Playwright公式イメージをベースにした実行環境 |
| `script/site-snapshot.mjs` | サイトを巡回して、HTMLとスクリーンショットを保存するスクリプト |

## 特長

- 開始URLから同じサイト内のリンクをたどり、全ページを取得します（同じURLは二度訪問しません）。
- 巡回範囲、踏まないURL（ログアウトなど）をオプションで指定できます。
- ログインが必要なサイトに対応しています。認証情報は環境変数で渡し、コードには書きません。
- `href` / `src` の値を伏せ字にして保存します。画像や広告のURLなど、アクセスごとに変わる部分が、比較時のノイズになるためです（`--keep-urls` で無効化できます）。
- `--url-rewrite` で、環境ごとに異なるホスト名をそろえたファイル名で保存でき、そのまま `diff` で比較できます。
- 途中で止めても、同じ出力先を指定すれば続きから再開できます。
- 取得に失敗したページは記録して、巡回を続けます。

## 動作環境

- Docker（動作確認：Rancher Desktop / macOS・Apple Silicon、2026-12-15）
- ベースイメージ：`mcr.microsoft.com/playwright:v1.50.1-jammy`
- Playwright：1.50.1（**イメージと同じバージョンに固定しています**）

> イメージ内のブラウザは、そのバージョン専用です。`playwright@latest` を入れると、ブラウザが見つからず `Executable doesn't exist` というエラーになります。

## セットアップ

```bash
git clone <このリポジトリのURL>
cd playwright-site-snapshot
docker build -t playwright-site-snapshot .
```

## 使い方

### 1. コンテナを起動する

```bash
docker run --rm -it --init --ipc=host \
  -v "$(pwd)/script:/app/script" \
  playwright-site-snapshot
```

- `script/` をマウントしているので、スクリプトを編集しても再ビルドは不要です。
- `--init` と `--ipc=host` は、コンテナ内でChromiumを安定して動かすための、Playwright公式の推奨設定です。
- 出力は `script/` 配下に作られます。

### 2. サイトを取得する（コンテナ内）

スクレイピング練習用に公開されているサイトで試す例です。

```bash
# 1回目
node site-snapshot.mjs https://quotes.toscrape.com/ --label a --max-pages 5 --delay 500 --out output/a
# 2回目
node site-snapshot.mjs https://quotes.toscrape.com/ --label a --max-pages 5 --delay 500 --out output/b
```

### 3. 2回分を比較する

```bash
diff -rq output/a/html output/b/html
```

差分がなければ何も表示されません。差分があるページは `differ` と表示されます。

### 環境が異なる2つのサイトを比較する

ホスト名が違うと、ファイル名も変わってしまい比較できません。`--url-rewrite` で、ファイル名を作るときだけホスト名をそろえます。

```bash
node site-snapshot.mjs https://staging.example.com/ --label staging --out output/staging \
  --url-rewrite=staging.example.com=www.example.com

node site-snapshot.mjs https://www.example.com/ --label production --out output/production

diff -rq output/staging/html output/production/html
```

### ログインが必要なサイト

認証情報は、環境変数で渡します（コマンド履歴やリポジトリに残さないよう注意してください）。

```bash
docker run --rm -it --init --ipc=host \
  -e SNAPSHOT_USERNAME='<ユーザー名>' -e SNAPSHOT_PASSWORD='<パスワード>' \
  -v "$(pwd)/script:/app/script" \
  playwright-site-snapshot
```

```bash
node site-snapshot.mjs https://example.com/ \
  --login-url https://example.com/login \
  --user-selector '#email' --password-selector '#password' --submit-selector 'button[type=submit]' \
  --logout-url https://example.com/logout
```

## オプション

| オプション | 説明 | 既定値 |
|---|---|---|
| `--label <name>` | 出力ディレクトリ名に付けるラベル | `default` |
| `--out <dir>` | 出力先。既存のディレクトリを指定すると続きから再開 | `ホスト_yyMMddHHmm_ラベル` |
| `--scope <prefix>` | 巡回対象のURL接頭辞（複数指定可） | 開始URLのオリジン |
| `--logout-url <prefix>` | 踏まないURL接頭辞（複数指定可） | なし |
| `--login-url <prefix>` | ログインページのURL接頭辞 | なし |
| `--user-selector <css>` | ID入力欄のセレクタ | なし |
| `--password-selector <css>` | パスワード入力欄のセレクタ | なし |
| `--submit-selector <css>` | ログインボタンのセレクタ | なし |
| `--url-rewrite=<from>=<to>` | ファイル名を作るときだけ、URLの文字列を置換（複数指定可） | なし |
| `--encoding <name>` | HTMLの保存時の文字コード（UTF-8以外は `iconv-lite` を使用） | `utf-8` |
| `--keep-urls` | `href` / `src` を伏せ字にせず保存 | 伏せ字にする |
| `--no-screenshot` | スクリーンショットを保存しない | 保存する |
| `--max-pages <n>` | 保存するページ数の上限（0で無制限） | `0` |
| `--delay <ms>` | ページ間の待機時間 | `0` |
| `--retries <n>` | 取得失敗時のリトライ回数 | `3` |
| `--timeout <ms>` | ページ読み込みのタイムアウト（0で無制限） | `30000` |

## 出力

```
output/a/
├── html/             # 1ページ1ファイル（ファイル名はURLから生成）
├── screenshot/       # 全画面スクリーンショット（jpg）
├── visitedUrls.txt   # 訪問済みURL（再開用）
├── urlQueue.txt      # 見つけたURL（再開用）
└── failedUrls.txt    # 取得に失敗したURLと理由（失敗があった場合のみ）
```

## 途中で止める・再開する

`Ctrl + C` で停止します。同じ `--out` を指定して再実行すると、訪問済みのページをスキップして続きから再開します。

## 注意事項

- **自分が管理しているサイト、または検証の許可を得たサイトにのみ使用してください。** `robots.txt` の確認は行いません。
- 相手のサーバーに負荷をかけないよう、`--delay` と `--max-pages` を指定することをおすすめします。
- 取得したHTMLとスクリーンショットには、ログイン後の個人情報などが含まれる場合があります。出力は公開せず、Git管理にも含めないでください。
