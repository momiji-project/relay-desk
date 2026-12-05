# Relay Desk

Google または LINE でサインインする、業務向けの日本語チャットです。参加者が見つけて入れる公開ルームと、当事者2人だけが履歴を閲覧できるダイレクトメッセージを備えています。

## 体験版を開く

この Mac で動作中の場合は [Relay Desk を開く](http://localhost:4318/) を選び、体験アカウントを選んでください。ZIPから初めて起動する場合は展開して、フォルダ内の `体験版を起動.command` を開きます。初回はNode.js 22.16以降と依存パッケージを取得するためのインターネット接続が必要です。

ターミナルで起動する場合は、展開したフォルダで次を実行します。

```sh
npm ci
npm run demo
```

ブラウザで [http://localhost:4318/](http://localhost:4318/) を開きます。別のブラウザまたはシークレットウィンドウで別の体験アカウントを選ぶと、送受信を同時に確認できます。終了は起動したターミナルで Ctrl+C です。4318番が使用中の場合は `npm run demo -- 4319` で変更できます。体験版のデータは `data/demo/` に保存します。

## 主な機能

| 領域 | 機能 |
| --- | --- |
| 公開ルーム | ルーム作成、説明文、検索、参加・退出、参加者一覧、管理者による投稿削除と固定 |
| 1対1の会話 | メンバー検索、重複しない会話作成、当事者のみに限定した履歴、固定 |
| メッセージ | 即時更新、引用返信、編集・削除、絵文字リアクション、履歴ページ送り、古いメッセージへの移動 |
| 整理 | 未読件数、お気に入り、未読バッジのミュート、横断検索、個人用の保存済み一覧 |
| 入力 | 同一タブでの下書き復元、表示名の変更、デスクトップのキーボード操作、モバイルのタッチ操作 |

PCでは Enter で送信、Shift+Enter で改行、Cmd/Ctrl+K で検索します。タッチ端末では送信ボタンを使用します。ミュートは会話一覧の未読バッジに適用されます。

## Google・LINEのサインイン設定

`.env.example` を `.env` にコピーし、利用する認証サービスのクライアントIDとシークレットをサーバー側で設定します。

| サービス | サーバーの設定 | 登録するコールバック |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | `BASE_URL/auth/google/callback` |
| LINE Login | `LINE_CLIENT_ID` / `LINE_CLIENT_SECRET` | `BASE_URL/auth/line/callback` |

表の `BASE_URL` を通信先のオリジンに置き換え、認証サービスに同一のURLを登録します。Google は Web アプリケーション用 OAuth クライアントを作成し、テスト公開中の場合は利用者をテストユーザーに追加します。LINE は LINE Login チャネルのチャネルIDとチャネルシークレットを使い、開発中のチャネルで試す場合は対象アカウントに権限を付与します。登録画面の詳細は各サービスの公式手順に従ってください。 [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [LINE Login のWeb連携](https://developers.line.biz/ja/docs/line-login/integrate-line-login/)

```sh
npm ci --omit=dev
npm start
```

- 社内向けに共有する場合は、既存のHTTPSリバースプロキシから `HOST`/`PORT` に転送します。送信先の `Host` は `BASE_URL` と一致させ、`/api/events` の応答をプロキシでバッファリングしない設定にしてください。
- このパイロットは1サーバープロセス・1ワークスペース構成です。招待制にする場合は `WORKSPACE_ACCESS_CODE` に十分長い参加コードを設定します。ログインと本人識別には認証サービスのユーザー識別子を使います。
- 投稿は `DATA_DIR` のSQLiteに保存します。認証モード用のデータベースと体験版用のデータベースは別々に管理します。
- クライアント認証情報の登録と実アカウントでのログインは、この提出時点では未実施です。外部ログインを模したアプリ内のコールバック処理と、公式サービス向けの認可URL生成を検証しています。

## 検証

```sh
npm ci
npm test
npm run test:browser
```

ブラウザ検証にはGoogle Chromeを使用します。4回の評価記録は [REVIEW.md](REVIEW.md) を参照できます。

## Cloudflare Pagesで公開する

Cloudflare Pagesの静的配信とPages Functionsを使用します。会話はSQLite付きDurable Objectに保存します。CloudflareのFreeプランで利用できる構成です。ホスト版は表示中のタブで約8秒ごとに更新を確認します。

1. Cloudflareの対象アカウントを選び、`cloud/wrangler.worker.jsonc` を指定してワークスペース用Workerをデプロイします。
2. 同じアカウントでPagesプロジェクトを作成します。ファイル内のプロジェクト名とWorker名はクラウド側とそろえてください。
3. Pages側にランダムな `DEMO_SIGNING_KEY` をシークレットとして設定すると、`/demo` を利用できます。サンプル環境はブラウザごとに独立し、有効時間は1時間です。
4. 静的アセットをビルドし、Pagesへデプロイします。

```sh
npm ci
npx wrangler deploy --config cloud/wrangler.worker.jsonc
node scripts/pages-build.mjs
npx wrangler pages deploy .pages-build --config cloud/wrangler.pages.jsonc --branch main
```

本番サインインを有効にする場合は、Google・LINEの認証情報をワークスペース用Workerのシークレットに設定します。コールバックはPagesの公開URLの `/auth/google/callback` と `/auth/line/callback` を登録します。招待制にする場合はWorkerの `WORKSPACE_ACCESS_CODE` を設定してください。
