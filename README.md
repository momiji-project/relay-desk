# TowaNote

TowaNoteは、読者とクリエイターがニックネームで交流する日本語のコミュニティチャットです。公開ルームと、当事者だけに表示される1対1の会話を備えています。

## Web版とインストール

[TowaNote](https://towanote.gurank.org/) · [公開体験版](https://towanote.gurank.org/demo)

ログイン画面の「ホーム画面に追加」から案内を開けます。iPhone・iPadではブラウザーの共有メニューから「ホーム画面に追加」を選び、「ウェブアプリとして開く」が表示されたらオンにして追加します。ホーム画面からTowaNoteを開き、アプリの設定で端末通知を選んで許可します。macOS Sonoma以降のSafariでは「Dockに追加」を使えます。 [Appleの追加手順](https://support.apple.com/ja-jp/guide/iphone/iphea86e5236/ios) · [WebKitの端末通知要件](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) · [SafariのWebアプリ](https://support.apple.com/ja-jp/104996)

ローカルで試す場合はNode.js 22.16以降で起動します。

```sh
npm ci
npm run demo
```

[http://localhost:4318/](http://localhost:4318/) を開き、体験アカウントを選びます。ローカルの体験用添付はローカルの `data/demo/attachments/` を使います。

## 会話と共有

- 実名の代わりに、利用者が決めたニックネームを使います。プロフィール画像は30種類の動物から選ぶか、自分の画像を登録できます。
- 公開ルームとダイレクトメッセージは別の一覧です。1対1の参加者以外には、その会話の存在、履歴、共有物は表示されません。
- 左右のパネルは開閉できます。右側には概要、共有、作品、ノート、タスクがあります。ノートは本人用です。タスクは会話で共有します。
- メッセージを長押しするか、その他の操作を開くと、返信・リアクションなどを選べます。公開ルームのアナウンスは管理者が固定します。
- 利用者は25種類のオリジナルリアクションを使えます。入力欄から開くスタンプには、30キャラクターそれぞれに50種類の絵柄があります。グループと個別の会話で送れます。
- メンションは会話の参加者を指定します。グループの投稿者は、既読共有者が3人以上の場合に人数を確認できます。名前付きの共有にも同意した参加者は、設定後の投稿についてニックネームも表示されます。一般のDMでは双方の同意以後の投稿を対象とし、公式会話ではBusinessの設定を適用します。
- PCは Enter で送信、Shift+Enter で改行、Cmd/Ctrl+K でメッセージ検索できます。

## 招待と運営画面

- 公開ルームの管理者は、招待URLと同じURLを入れたQRコードを共有できます。登録済みのニックネームで参加します。パスワード付きルームでは参加時にルーム専用のパスワードを入力します。招待URLの再発行で以前のURLは失効します。参加方法の変更後も在籍済みのメンバーは引き続きアクセスできます。
- サイト運営者は `/owner` の「Businessアカウント」から、新しいBusinessの最初の運営者を招待できます。招待URLは発行直後に表示され、48時間以内に一度だけ使用できます。使用前の招待は同じ画面から取り消せます。招待された運営者が `/manage` で登録を完了すると、Businessアカウントとそのオーナー権限が作成されます。
- 既存Businessに担当者を加える場合は、その運営画面から期限付きの招待を発行します。初期セットアップ用のWorkerシークレット `OPERATOR_BOOTSTRAP_CODE` は、運営者が一人も登録されていない環境で利用できます。いずれも有効な招待リンクから登録画面が開きます。
- 運営画面では、権限のある公式アカウントを切り替え、登録人数、管理するグループ、公式窓口への問い合わせを確認できます。登録人数は、対象のグループに参加中か、その窓口に問い合わせた一般ユーザーを重複なく集計します。
- 一般ユーザーは「運営に問い合わせる」から窓口を選びます。問い合わせはその運営アカウントの担当者が確認できます。一般ユーザー同士のDMは当事者の画面に表示されます。
- ロック付きルームでは、本番Workerの `ROOM_PASSWORD_KEY` に長いランダムな値を設定します。この鍵はデプロイをまたいで維持します。

## 作品案内

グループの管理者は、タイトルと外部販売ページのHTTPSリンクを登録・撤回できます。Businessでは、オーナーと管理者が対象グループの「作品案内」で変更でき、担当者は掲載内容を確認できます。参加者は会話の「作品」タブで案内を見られます。既定の許可先は `codoc.jp` と `www.codoc.jp` です。別サービスへ移行するときはWorkerの `SUBSCRIPTION_HOSTS` に対象ホスト名を登録し、案内リンクを差し替えます。体験版には支払や購読登録を伴わないサンプルページがあります。

実際の作品と掲載先は、利用サービスの規約に沿って運用してください。codocのクリエイター向け規約には、成人・性的表現と該当サイトへのリンクに関する禁止事項があります。個別の記事の掲載可否はcodocの判断です。 [codoc 利用規約](https://codoc.jp/ja/docs/termsofuse)

## 認証を有効にする

| サービス | Workerの設定 | コールバック |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | `/auth/google/callback` |
| LINE Login | `LINE_CLIENT_ID`、`LINE_CLIENT_SECRET`、`LINE_LOGIN_ALLOWED=true` | `/auth/line/callback` |
| メール確認コード | `EMAIL_AUTH_ID_KEY` とメール送信設定 | アプリ内で6桁の確認コードを入力 |
| メールとパスワード | `FIREBASE_AUTH_API_KEY` | アプリ内で入力 |
| SMS | `TWILIO_ACCOUNT_SID`、`TWILIO_AUTH_TOKEN`、`TWILIO_VERIFY_SERVICE_SID`、`SMS_SUBJECT_KEY` | アプリ内で確認コード入力 |

公開用のコールバックには `https://towanote.gurank.org` を先頭に付けて登録します。Google CloudのGoogle Auth Platformでウェブアプリ用OAuthクライアントを作り、LINE DevelopersでWeb用のLINE Loginチャネルを作ります。Googleの要求範囲は `openid email`、LINEは `openid` です。ログインには各サービスの識別子を使い、メールアドレスやプロフィールを連絡先へ取り込みません。初回サインイン後に表示用のニックネームを選びます。招待制の環境ではWorkerの `WORKSPACE_ACCESS_CODE` を設定します。 [Google Auth Platform](https://support.google.com/cloud/answer/15544987?hl=en) · [LINE Login Web連携](https://developers.line.biz/ja/docs/line-login/integrate-line-login/)

SMSは日本の携帯電話番号を対象とします。実配信に使うTwilio Verifyは従量課金です。TowaNoteは、電話番号から専用の鍵で作った照合値をアカウント識別子として保存します。この鍵は発行後も維持します。 [Twilio Verify](https://www.twilio.com/docs/verify) · [Verifyの料金](https://www.twilio.com/ja-jp/verify/pricing)

メール確認コードを有効にするには、送信設定に加えて `EMAIL_AUTH_ID_KEY` を設定します。初回と再ログインは同じ手順です。認証用アドレスは鍵付きの変換値で照合し、ログイン後の通知先登録と受信設定はプロフィール画面から利用者が行います。`EMAIL_AUTH_ID_KEY` は既存ユーザーを同じIDへ紐付けるため、運用開始後は維持します。

既存のメール・パスワード認証を使用する環境では、専用のFirebaseプロジェクトのAuthenticationで「メール/パスワード」を設定し、Web APIキーをWorkerへ登録します。メールアドレス確認済みの登録ユーザーがログインできます。 [Firebaseのメール・パスワード認証](https://firebase.google.com/docs/auth/web/password-auth)

期間限定の動作確認用ユーザーは `PILOT_EMAIL_LOGIN` に設定できます。指定ドメインのテスト用メールアドレス、十分に長いランダムなパスワードから作ったダイジェスト、有効期限を登録します。設定形式は `.env.example` を参照してください。

LINEのユーザー識別子は、LINEで友だち検索に使うIDとは別です。公式アカウントによる通知は、ログインと別の連携です。公式アカウントからのプッシュには友だち追加などの条件や利用規約が適用されます。 [LINEユーザー識別子](https://developers.line.biz/ja/faq/) · [LINE Messaging API](https://developers.line.biz/ja/reference/messaging-api/#send-push-message) · [LINE Loginボタンのガイドライン](https://terms2.line.me/LINE_Developers_Guidelines_for_Login_Button)

## 添付先とLark Base

会話、履歴の検索、未読や設定、添付の参照情報はCloudflareのSQLite Durable Objectで管理します。ファイル本体はユーザーが指定したLark Baseの添付列に置きます。共有タブはCloudflare上の参照情報を先に表示し、必要なファイルだけを取得します。取得のたびにTowaNoteが参加権限を確認します。

専用Baseにテーブルを1つ用意し、テキスト列の `添付ID` と、添付ファイル列の `ファイル` を設定します。Lark Driveの専用フォルダは不要です。本番Workerには、利用者が指定したLarkアプリとBaseを `LARK_ATTACHMENT_APP_ID`、`LARK_ATTACHMENT_APP_SECRET`、`LARK_ATTACHMENT_BASE_ID`、`LARK_ATTACHMENT_TABLE_ID` で設定します。列名を変えた場合は `LARK_ATTACHMENT_ID_FIELD` と `LARK_ATTACHMENT_FILE_FIELD` を指定します。アプリは指定Baseへの添付アップロード、レコードの作成・取得・削除に必要な権限だけを持たせます。公開体験版に設定済みのLarkアカウントを共有することはありません。

試験版の添付は1ファイル20 MBまでです。PNG・JPEG・WebP、MP4・WebM、PDF、UTF-8のTXT・CSV、Word（DOC・DOCX）、Excel（XLS・XLSX）、PowerPoint（PPT・PPTX）を扱います。文書は会話や「共有」からダウンロードできます。Larkの設定がそろうまでは本番の添付操作を無効にします。Lark Baseの添付は、その組織のDocsストレージ上限の対象です。 [Lark Baseの添付フィールド](https://www.larksuite.com/hc/en-US/articles/360048488232-use-attachment-fields-in-base) · [Microsoft Officeの形式一覧](https://learn.microsoft.com/en-us/office/compatibility/office-file-format-reference)

## 端末通知・登録メール・継続連絡

- 1対1の新着と自分宛てのメンションは、端末、メール、オフから通知方法を選べます。端末通知にはWorkerの `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT` を使います。
- 「設定」→「プロフィールと通知」で受け取り方を保存したあと、「テスト通知を送る」で確認できます。宛先は、開いている端末の登録済み通知先、または認証済みのメールアドレスです。送信後は端末の通知やメール受信箱で確認してください。
- 本番の確認・通知メールはCloudflare Email Sendingの `TOWANOTE_EMAIL` バインディングと、十分長い `CONTACT_CODE_KEY` を使います。差出人は `TowaNote <notifications@notify.towanote.gurank.org>` に固定し、個人のメールアドレスや返信先は追加しません。メール通知は宛先の受信確認後、利用者が明示的に選んだ場合のみ送ります。別環境では `RESEND_API_KEY` と `RESEND_FROM` を代替の送信設定として使えます。
- 障害時連絡と作品案内は別の任意登録です。通知や登録メールに会話本文・投稿者名は含めません。
- サイト管理の「継続連絡」では、緊急連絡用LINEの友だち追加URLと、運営者が管理する外部の障害情報ページを設定できます。設定したURLはログイン画面と利用者の「大切な連絡」に表示されます。利用者は事前に友だち追加やブックマークを済ませ、TowaNoteの停止中も案内先を参照できます。LINEの友だち追加や外部ページへのアクセスは利用者がリンク先で行います。 [LINE公式アカウントの友だち追加用リンク](https://developers.line.biz/ja/docs/messaging-api/sharing-bot/)
- LINE公式アカウントのガイドラインでは、アダルト関連としてメンズエステや関連する店舗・サービスの情報提供が制限例に含まれています。緊急連絡は運用状況の案内に使い、作品案内・外部リンクを含む各配信の可否は、内容と案内先に適用される利用規約を確認してください。 [LINE公式アカウントガイドライン](https://terms2.line.me/official_account_guideline_jp)
- 障害に備えて、事前に同意済みの連絡先を暗号化して退避できます。Workerの `RECOVERY_EXPORT_KEY` を設定し、最新版の `scripts/contact-backup.mjs` を使います。最終照合までに対象の同意や宛先が変わった場合は、暗号化ファイルの確定を中止します。暗号化パスフレーズは `RELAY_BACKUP_PASSPHRASE` で指定し、退避ファイルと別に保管します。過去の退避は取得時点の内容なので、送信前に確認できる限り最新の撤回を反映します。
- 本番の接続確認は `node scripts/contact-backup.mjs check https://towanote.gurank.org` で実行できます。取得対象は認証応答のみです。設定済みのMacでは、退避用キーをmacOSのログインキーチェーンにある `org.gurank.towanote.continuity-export`（アカウント `operator`）から読み出します。この方法は本番ドメインだけで有効です。別環境では実行時に `RECOVERY_EXPORT_KEY` を渡してください。作成済みのファイルの復号には、退避用キーと独立した暗号化パスフレーズを使います。
- 連絡先を移行する場合は何を希望したかと撤回を引き継ぎます。配信サービス側でも解除ができる状態を作り、障害連絡の同意だけで作品案内を送ることは避けます。 [個人情報保護委員会のガイドライン](https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/) · [消費者庁のメール広告案内](https://www.no-trouble.caa.go.jp/spam/about.html)

## ビルド・検証

```sh
npm ci
npm test
npm run test:browser
node scripts/pages-build.mjs
npx wrangler deploy --config cloud/wrangler.worker.jsonc
npx wrangler pages deploy .pages-build --project-name relay-desk --branch main
```

CloudflareはPagesとSQLite付きDurable Objectを使います。Worker側はPagesからの内部呼び出しで公開用APIを処理します。アプリ本体は無料プランでも利用できる構成です。メール送信の宛先範囲、利用上限や料金は、設定したCloudflare Email Sendingのプランに従います。
