# 「このブラウザを記憶」（設計案）

> 状態：**予定**。未実装の設計案であり、利用者の判断を待つ点を [未決事項](#未決事項) に挙げる。
> 既定の「このタブだけ」（15 分の無操作か 12 時間で鍵を捨てる）は別の変更で実装しており、この文書では扱わない。
> 前提のペアリングは [`browser-pairing-v1.md`](browser-pairing-v1.md)、形式モデルは [`formal/crypto/browser_remember.spthy`](../../formal/crypto/browser_remember.spthy) にある。

ペアリングしたブラウザは、記録を復号する鍵をメモリだけに置くので、再読み込みのたびにペアリングし直す。
この文書は、利用者が選んだ場合に限り、ブラウザを最長 14 日まで記憶する手順を定める。
記憶している間も、鍵はパスキーとサーバの割り符の両方がそろわないと開けない形でだけ保存する。

## 要件

所有者が承認した値である（NIST SP 800-63B、OWASP、Signal と WhatsApp の連携端末、Bitwarden、Proton の調査に基づく）。

| 項目 | 値 |
| --- | --- |
| 既定 | このタブだけ。記憶は利用者が選ぶ |
| 登録の期間 | ペアリングから 7 日。延長はアプリの承認か QR コードの読み取りで、ペアリングから最長 14 日。使っても延びない |
| 保存するもの | 包んだ鍵 Wrap(KEK, DEK) だけ。KEK = HKDF(PRF 出力 ‖ サーバの割り符)。復号した記録は保存しない（暗号文は可） |
| ロック | 15 分の無操作か、15 分続けて非表示で、DEK をメモリから捨てる。記憶していても 12 時間ごとに解除を求める |
| 解除 | パスキーの PRF（`userVerification: "required"`）か、アプリの承認または QR コードの読み取り。PRF のない環境は後者だけ |
| しないこと | PIN による包み（サーバの回数制限付きの OPRF なしでは、手元で総当たりできる） |
| 失効 | アプリに連携中のブラウザと最終使用を一覧し、失効できる。失効は割り符とセッションを直ちに消し、ブラウザは次の通信で保存を消す。14 日使わない、または電話が 14 日同期しないと自動で失効する |
| 環境 | プライベートウィンドウでは記憶を出さない（確実には判定できないので努力目標とする提案がある、[画面](#画面)と[未決事項](#未決事項)）。`navigator.storage.persist()` を求める。保存が消えたら再ペアリングに戻す |

## 鍵の階層

### 現在

| 鍵 | 作り方 | 持つもの |
| --- | --- | --- |
| `K` | 最初の端末の乱数 32 byte | アプリだけ |
| バッチ鍵 `BK`（この文書の DEK） | HKDF-SHA256(`K`, info `ashidori batch v1`) | アプリ。ペアリングしたブラウザのメモリ（取り出し不可の `CryptoKey`） |
| `Ka` | HKDF-SHA256(`K`, info `ashidori batch auth v1`) | アプリだけ |
| 閲覧端末のトークン `T` | ブラウザの乱数 32 byte | ブラウザのメモリ。サーバは SHA-256 |

ブラウザは、ペアリングで HPKE の付与を開いて `BK` の 32 byte を得て、取り出し不可の鍵として読み込み、元の byte 列を消す。
`BK` は回転しないので、一度漏れると全期間の記録が読める（[`web-viewer.md`](../web-viewer.md)）。
この性質は記憶でも変わらない。記憶で増えるのは、`BK` を開ける状態でいられる期間である。

### 記憶で加える値

H は SHA-256、‖ は連結、`lp(x)` は 1 byte の長さに続く `x` である。ラベルは ASCII で終端を含めない。

| 値 | 長さ | 作り方 | 置き場所 |
| --- | --- | --- | --- |
| `regId` | 16 | ブラウザの乱数 | IndexedDB、D1 |
| `credId`、パスキーの公開鍵 | 可変 | `navigator.credentials.create` | `credId` は IndexedDB と D1。公開鍵は D1 |
| `prfSalt` | 32 | ブラウザの乱数。PRF の `eval.first` に渡す | IndexedDB |
| `prfOut` | 32 | 認証器の PRF（WebAuthn が `WebAuthn PRF` ‖ 0x00 ‖ `prfSalt` を hmac-secret に渡す） | 解除中のメモリだけ |
| 割り符 `s` | 32 | ブラウザの乱数。送った後は手元から消す | D1 だけ |
| `KEK` | 32 | HKDF-SHA256(IKM = `prfOut` ‖ `s`, salt = `regId`, info = `ashidori remember kek v1` ‖ lp(viewerId)) | 作った直後に使い、保存しない |
| `wrapped` | 60 | iv（12）‖ AES-256-GCM(`KEK`, iv, `BK`, aad = `ashidori remember wrap v1` ‖ `regId` ‖ lp(viewerId)) | IndexedDB |
| `kcv` | 32 | H(`ashidori remember kcv v1` ‖ `regId` ‖ `BK`) | IndexedDB |
| 識別鍵 `skI`、`pkI` | 65（公開鍵） | ECDSA P-256。`skI` は取り出し不可 | `skI` は IndexedDB、`pkI` は D1 |
| `regMac` | 32 | HMAC-SHA256(HKDF-SHA256(`BK`, info `ashidori remember reg v1`), `ashidori remember reg v1` ‖ `regId` ‖ lp(viewerId) ‖ `pkI` ‖ H(`credId`) ‖ prf の有無（1）) | D1 |
| 記憶トークン `R` | 32 | ブラウザの乱数（`T` と同じ形式） | IndexedDB。D1 は `r:` ‖ SHA-256(`R`) |
| 閲覧セッション `S` | 32 | サーバが解除のたびに発行。期限は解除から 12 時間かつ登録の期限まで | メモリだけ。D1 は SHA-256 |

PRF のない環境では `prfSalt`、`s`、`wrapped` を作らず、解除はアプリの承認だけになる（`credId` がなければ H(`credId`) の代わりに 0 を 32 byte）。

各値の役割は次のとおりである。

- **`KEK` に `prfOut` と `s` の両方を入れる**：サーバは `s` を持つが `prfOut` と `wrapped` を持たない。ディスクの複製は `wrapped` を持つが `prfOut` と `s` を持たない。失効で `s` を消せば、失効の前に `s` も `prfOut` も持ち出していない者は、後からパスキーを得ても `wrapped` を開けない（Proton の分割鍵と同じ考え方）。
- **`kcv`**：アプリの承認で届いた鍵が登録時の `BK` と同じことを確かめる。サーバが自分の鍵を封じて渡し、偽の記録を見せることを防ぐ。
- **`skI` と `regMac`**：アプリは、承認の要求が登録したブラウザから来たことを `skI` の署名で確かめる。`pkI` はサーバから受け取るので、`regMac` を `BK` で確かめてから信じる。`regMac` は「`BK` を知る者が作った」ことしか示さないので、`BK` が一度漏れれば登録は偽造できる。その時点で `BK` は漏れているので、失うものは増えない。
- **`R` と `S` の分離**：ディスクに残る `R` は記憶の経路（解除の challenge、解除、承認の要求、自分の失効）だけに使え、記録を取得できない。記録の取得はメモリだけの `S` で行う。

パスキーの登録は `userVerification: "required"`、`attestation: "none"`、`residentKey: "discouraged"`、`user.id` は登録ごとの乱数 16 byte、RP ID はビューアのホストとする。
同期するパスキーは別の端末でも同じ `prfOut` を出すので、`prfOut` を「このブラウザだけの秘密」とはみなさない。
このブラウザに結び付くのは IndexedDB の `wrapped` と `R` であり、パスキーとの組合せで初めて開ける。

`navigator.credentials.get` の結果をサーバに送るときは、`rawId`、`authenticatorData`、`clientDataJSON`、`signature` だけを明示して送る。
`getClientExtensionResults()` の PRF の結果を含むオブジェクトを丸ごと送らない。サーバは `s` を持つので、`prfOut` まで渡ると分割が崩れる。

## 手順

### 登録

記憶はペアリングの期限の一つとして選ぶ。
ペアリング v1 の手順と transcript `th` は変えない。`ttl` に 604800（7 日）を加えるだけである。

```mermaid
sequenceDiagram
  participant W as ブラウザ
  participant S as 同期サーバ
  participant P as アプリ
  actor U as 利用者
  U->>W: 「このブラウザを記憶（7 日）」を選ぶ
  W->>S: 試行の作成 {commit, tokenHash, remember: true}
  U->>P: QR コードを読み取る
  P->>S: claim
  S-->>P: {id, commit, remember: true}
  P->>P: 期限の選択肢に「7 日（このブラウザを記憶）」を出す
  P->>S: nonce {nA, scope, ttl: 604800}
  Note over W,P: ペアリング v1 のとおり 4 語を照合し、承認と確認
  S-->>W: grant
  W->>W: grant を開く。ttl = 604800 かつ自分が記憶を選んだときだけ続ける
  W->>S: POST challenge {purpose: register}（T）
  W->>W: credentials.create（PRF）、必要なら credentials.get
  W->>W: s、KEK、wrapped、kcv、skI、regMac、R を作り、BK の byte 列を消す
  W->>S: POST register {attestation, s, pkI, regMac, prf, hash(R), label}（T）
  S->>S: WebAuthn の登録を検証し、T を無効にして S を発行
  S-->>W: {S, expiresAt, hardExpiresAt}
```

- `ttl` は `th` と 4 語に入るので、ブラウザはアプリが 7 日に同意したことを確かめられる。サーバの応答の `ttl` だけを信じない。
- サーバは、機能が有効で、作成時に `remember: true` を受けた試行にだけ 604800 を受理する。
- 登録の準備は、ブラウザが付与の `BK` の byte 列を消す前に行う。失敗しても消す。
- `ttl` = 604800 の閲覧端末の `T` は、登録が終わるまで register と decline と自分の失効にしか使えない。D1 には最初から `p:` ‖ SHA-256(`T`) で保存し、古い Worker が認証できない形にする（`v:` だけを知る古い Worker に戻っても、登録前の `T` で batch を取得できない）。decline は同じ文で `v:` に替える。登録できなければ、ブラウザは decline を送り、「このタブだけ」として続ける（サーバは期限をペアリングから 12 時間に縮め、`T` を通常の閲覧トークンにする）。登録も decline もないまま 10 分過ぎた閲覧端末は失効させる。
- `create` で PRF の結果が返らない認証器では、新しい challenge で `get` を 1 回行い、結果を得てから保存を確定する。`NotAllowedError`（取り消し）は再試行を示し、`prf.enabled` が偽なら PRF なしの記憶に進む。

### PRF による解除

```mermaid
sequenceDiagram
  participant W as ブラウザ
  participant S as 同期サーバ
  W->>S: POST challenge {purpose: unlock}（R）
  S-->>W: {challenge}（regId、用途に束縛、2 分、一回限り）
  W->>W: credentials.get（allowCredentials = [credId]、UV 必須、prf.eval.first = prfSalt）
  W->>S: POST unlock {rawId, authenticatorData, clientDataJSON, signature}（R）
  S->>S: challenge を消費し、署名と状態を確かめる
  S-->>W: {s, S, expiresAt}
  W->>W: KEK を導き、unwrapKey で取り出し不可の BK を得る。prfOut と s を消す
```

サーバは同じ文の中で次をすべて確かめてから `s` を返す。

| 確かめること | 理由 |
| --- | --- |
| `R` が登録のものである | 要求者の特定 |
| challenge がこの `regId` と用途 unlock に発行したもので、未使用で、2 分以内。使用済みにする | 再送の拒否 |
| `clientDataJSON` の type、challenge、origin（ビューアのオリジン）、`authenticatorData` の rpIdHash、UP と UV のフラグ、登録した公開鍵による署名、`rawId` = 登録の `credId` | パスキーの本人確認。`allowCredentials` だけに頼らない |
| signCount：保存値が 0 でなく、新しい値が保存値以下（0 を含む）なら拒否する。登録時から 0 の資格情報（同期するパスキー）は 0 のままを許す | 複製した認証器の検出 |
| 登録が active、現在 < `expiresAt`、承認端末が失効していない、利用者が停止されていない | 失効と期限 |

**`R` だけでは `s` を返さない。**
`prfOut` が `KEK` に入るので、`R` だけで `s` を返しても `BK` の秘匿は保たれる。
しかしディスクを複製した者は、失効の前に `R` で `s` を取得して保存できる。後でパスキーを得れば、失効の後でも開ける。
解除ごとにパスキーの本人確認を求めるので、`s` を得るには失効の前にパスキーも持っている必要がある（形式検証の `COOKIEONLY`）。

### アプリの承認と QR コードによる解除

ブラウザは一時的な X25519 の鍵 `eE` を作り、要求 `req` を `skI` で署名して送る。

| 欄 | 内容 |
| --- | --- |
| `req` | `ashidori remember req v1` ‖ `regId` ‖ lp(viewerId) ‖ 用途（1：解除、2：延長と解除）‖ `pkE`（32）‖ 乱数（16）‖ 作成時刻（ms、8） |
| 署名 | ECDSA P-256（SHA-256）、`skI` |
| 番号 | H(`ashidori remember num v1` ‖ `req`) の先頭 2 byte を 100 で割った余り。2 桁で表示する |
| 付与 | HPKE（ペアリングと同じ方式）。宛先 `pkE`、info = `ashidori remember grant v1` ‖ H(`req`)、平文 = 0x01 ‖ `BK`、81 byte |

1. ブラウザは `POST requests {req, sig}`（`R`）を送り、2 桁の番号と「アプリで承認してください」を表示する。QR コードの経路では `ashidori://viewer-unlock?server=<origin>&q=<要求 ID>&h=<H(req) の 16 進>` も表示する。
2. アプリは「ブラウザ」の承認の画面で要求を取得する。番号の経路では利用者にブラウザの番号を入力させ、QR コードの経路では読み取った `h` を H(`req`) と比べる。
3. アプリは `regMac` を `BK` で、署名を `pkI` で確かめ、作成時刻が 10 分以内で、用途と viewerId が登録と合うことを確かめてから、付与を封じて `POST approve` する。延長ならサーバは同じ文で期限を延ばす。
4. ブラウザは付与を開き、`kcv` = H(… ‖ `BK`) を確かめてから、取り出し不可の鍵として読み込む。
   サーバは承認を受けた文で `S` を発行し、HPKE で `pkE` に宛てて封じて返す（info = `ashidori remember session v1` ‖ H(`req`)）。`R` だけを盗んだ者は、正しい承認の結果を取得しても `S` を開けない。

2 桁の番号は利用者が操作の対象を取り違えないための補助であり、認証の強さには数えない。
サーバは 100 通りを試せば同じ番号の `pkE` を作れる。`pkE` のすり替えを防ぐのは `skI` の署名である（形式検証の `NOSIG`）。
QR コードの経路では、カメラがサーバを通らないので `pkE` は署名なしでも確かめられる。それでも署名を残し、既存の登録の持ち主による要求であることを確かめる。

PRF のない環境、パスキーを失った場合、期限切れからの延長は、この経路だけで解除する。

### 延長

延長は用途 2 の承認であり、解除も兼ねる。
サーバは承認と同じ条件付きの一文（またはトランザクション）で、`viewer_remember.expires_at` = min(現在 + 7 日, `anchorAt` + 14 日) とし、`S` を発行する。`anchorAt` はペアリングで閲覧端末ができた時刻で、変わらない。
閲覧端末の `devices.expires_at` は最初からハード上限（`anchorAt` + 14 日）なので、延長では変えない。認証は両方の期限を確かめる。
ブラウザが表示する期限はサーバの応答であり、ブラウザは確かめられない。期限はサーバが強制するもので、悪意あるサーバは延長も短縮もできる（可用性の問題として受け入れる）。

### 失効

| 起点 | 操作 |
| --- | --- |
| アプリ（0.22 以降の全版） | 既存の `POST /v1/devices/:viewerId/revoke` |
| ブラウザ | 「このブラウザの記憶をやめる」：`R` をメモリに写してから IndexedDB とメモリの鍵を消し、`R` で自分の失効を送る（期限付き、失敗は再送しない。サーバ側は自動失効で終わる） |
| 管理ページ | 既存の `POST /admin/devices/:id/revoke` |
| 承認端末の失効 | 既存の連動（migration 0008 のトリガー）で閲覧端末が失効し、下のトリガーが続く |
| 定期処理（10 分ごと） | ハード上限、承認端末の最後の同期（`last_sync_at`）が 14 日前、最終使用が 14 日前、登録も decline もない 10 分 |

閲覧端末の `revoked_at` を設定する更新に、新しいトリガーで次を同じトランザクションで続ける：`s` を 0 で上書きしてから NULL にし、`R` と `S` のハッシュを NULL にし、未完了の challenge と要求を中断する。
古い Worker が失効させても連動する。
ブラウザは次の通信で `401 {"error": "revoked"}` を受けたら、IndexedDB、暗号文のキャッシュ、メモリの鍵を消して、未登録の画面に戻る。

「14 日使わない」は、ペアリングから 14 日というハード上限があるので、現在の値では先に効くことがない。延長の規則を変えた場合に備えて残す。

### 巻き戻しと再送

| 場面 | 結果 |
| --- | --- |
| 別の登録の `s` や `wrapped` を組み合わせる | `KEK` の salt と info、GCM の aad に `regId` と viewerId が入るので開けない |
| IndexedDB を失効の前の状態に戻す | PRF の経路では開けない（正直なサーバは失効した登録に `s` を返さない）。承認の経路は、正直なサーバが失効した登録の要求を受け付けず、アプリに示さないことに頼る |
| 失効の前に `s`、`prfOut`、`BK` のどれかを持ち出していた | 失効は効かない（`s` と `prfOut` の両方、または `BK` があれば開ける） |
| 古い承認の要求をサーバが再送する | アプリは作成時刻で拒否する。受理しても、宛先の `eE` はブラウザのメモリにしかなく、すでに捨てている |
| サーバが期限を巻き戻す、失効を取り消す | 防げない。悪意あるサーバは `s` を持つが、`prfOut` と `wrapped` がないので読めない |
| D1 を Time Travel で復元する | 失効した登録の `s` と状態が戻りうる。復元の手順に「記憶の登録をすべて失効させる」を加える。Time Travel は有料プランで 30 日、無料で 7 日、消した `s` を保持する |

## サーバ

### API

| メソッド | 経路 | 認証 | 本文 → 応答 |
| --- | --- | --- | --- |
| GET | `/v1/viewer-features` | なし | → `{remember: bool}` |
| POST | `/v1/viewer-remember/challenge` | `T`（register）、`R`（unlock） | `{purpose}` → `{challenge, expiresAt}` |
| POST | `/v1/viewer-remember/register` | `T` | `{regId, credential, prf, share?, pkI, regMac, rememberHash, label}` → `{session, expiresAt, hardExpiresAt}` |
| POST | `/v1/viewer-remember/decline` | `T` | → `{expiresAt}` |
| POST | `/v1/viewer-remember/unlock` | `R` | `{assertion}` → `{share, session, expiresAt, hardExpiresAt}` |
| POST | `/v1/viewer-remember/requests` | `R` | `{req, sig}` → `{id, expiresAt}` |
| GET | `/v1/viewer-remember/requests/:id` | `R` | → `{state, grant?, sealedSession?, expiresAt?}`（`sealedSession` は `pkE` 宛て） |
| GET | `/v1/viewer-remember/requests` | アプリの端末 | → 未完了の要求と登録の記録（`regId`、viewerId、`pkI`、`regMac`、`label`、期限） |
| POST | `/v1/viewer-remember/requests/:id/approve` | アプリの端末 | `{grant}` → `{state}` |
| POST | `/v1/viewer-remember/requests/:id/abort` | `R` かアプリの端末 | → `{state}` |
| POST | `/v1/devices/:id/revoke` | 既存（`R` も自分自身だけ可） | → 既存 |

- `S` で使えるのは既存の閲覧端末の経路（`GET /v1/devices`、`GET /v1/batches`、batch の取得）だけである。認証の文で、登録が active で `S` の期限内であることを毎回確かめる。
- `GET /v1/devices` は閲覧端末に `remembered`、`label`、`lastUsedAt`、`hardExpiresAt` を加える。
- 回数制限：challenge と unlock は登録ごとに 10 回 / 10 分、要求の作成は登録ごとに 5 回 / 10 分、承認待ちの要求は登録ごとに 1 件。

### D1 のデータモデル

閲覧端末（`devices.kind = 'viewer'`）はそのまま使い、記憶する端末の `expires_at` をハード上限にする。
`viewer_remember` の行は、`ttl` = 604800 の閲覧端末ができた文と同じトランザクションで `pending`（`anchor_at` だけを持つ）として作り、register で `active` にする。decline と 10 分の期限切れで行を消す。
外部キーは張らない。古い Worker が閲覧端末の行を消しても、新しい Worker の定期処理が残りを消す。

`viewer_remember`（登録ごとに 1 行）：

| 列 | 型 | 内容 |
| --- | --- | --- |
| `id` | TEXT PK | `regId`（base64url） |
| `device_id`、`user_id`、`granted_by` | TEXT | 閲覧端末、利用者、ペアリングを承認した端末。`device_id` は UNIQUE |
| `state` | TEXT | `pending`、`active`、`expired`、`revoked` |
| `remember_hash` | TEXT UNIQUE | `r:` ‖ SHA-256(`R`) |
| `session_hash`、`session_expires_at` | TEXT、INTEGER | `S` のハッシュと期限（解除から 12 時間、かつ `expires_at` まで） |
| `share` | BLOB | `s`（32 byte）。PRF なしは NULL。失効とハード上限で NULL |
| `cred_id`、`cred_public_key`、`cred_alg`、`sign_count` | BLOB、BLOB、INTEGER、INTEGER | パスキー（COSE の公開鍵） |
| `prf` | INTEGER | 0 か 1 |
| `pk_i`、`reg_mac` | BLOB | 65 byte、32 byte |
| `label` | TEXT | ブラウザが付けた名前（例「Chrome / Windows」）。アプリで表示だけに使う |
| `anchor_at`、`expires_at`、`hard_expires_at` | INTEGER | ペアリングの時刻、現在の期限、`anchor_at` + 14 日。すべて D1 の時計 |
| `created_at`、`last_used_at`、`last_unlock_at` | INTEGER | `last_used_at` は解除の成功と `S` による取得（時単位）で更新し、challenge の取得では更新しない |
| `ended_at`、`end_reason` | INTEGER、TEXT | `user`、`browser`、`admin`、`approver`、`hard`、`idle`、`phone`、`unregistered` |

`viewer_remember_challenges`：`id`、`reg_id`（register では viewerId）、`purpose`（`register`、`unlock`）、`challenge`（32 byte）、`expires_at`、`used_at`。

`viewer_remember_requests`：`id`、`reg_id`、`purpose`（1、2）、`req`、`sig`、`state`（`open`、`approved`、`aborted`）、`grant`、`sealed_session`（`pkE` 宛てに封じた `S`）、`approved_by`、`created_at`、`expires_at`（5 分）。
承認の文は、`grant` と `sealed_session` の保存、`S` のハッシュと期限の設定、延長なら `expires_at` の更新を、登録が active か期限切れ（ハード上限の前）で失効していないことを条件に一度に確定する。失効のトリガーは未完了の要求を `aborted` にし、`grant` と `sealed_session` を消す。

承認端末の同期は、`devices` に加える `last_sync_at`（時単位）で判定する。アプリの端末が batch を確定したとき、または `GET /v1/batches` で取得したときに更新する。`last_seen_at` は同期しない要求でも更新され、batch の最終時刻は送るものがない間に止まるので、どちらも使わない。古い Worker は `last_sync_at` を更新しないので、14 日を超えて巻き戻した場合は自動失効が早く効く（閉じる側に倒れる）。

## 状態機械

ブラウザの状態は次の五つである。

| 状態 | メモリ | IndexedDB | 画面 |
| --- | --- | --- | --- |
| 未登録 | なし | なし | ペアリング |
| 解除中 | `BK`、`S` | 登録 | 記録 |
| ロック | なし | 登録 | ロックの画面 |
| 期限切れ | なし | 登録 | 延長の画面 |
| 失効 | なし | 消去中 | 「登録が解除されました」の後、未登録 |

| 遷移 | 契機 | 処理 |
| --- | --- | --- |
| 未登録 → 解除中 | 7 日でペアリングし、登録に成功 | `persist()` を求める |
| 解除中 → ロック | 15 分の無操作、15 分続けて非表示、解除から 12 時間、「ロック」、再読み込み、タブを閉じる | `BK`、`S`、`prfOut`、`s`、復号した表示、地図の Worker のデータを捨てる |
| ロック → 解除中 | PRF の解除、承認、QR コード | 新しい `S` |
| 解除中、ロック → 期限切れ | `expiresAt` を過ぎた（サーバの `401 {"error": "expired"}` か手元の時刻） | ロックと同じ |
| 期限切れ → 解除中 | 延長の承認（`hardExpiresAt` まで） | 期限を更新 |
| どの状態 → 失効 | `401 {"error": "revoked"}`、ハード上限、「このブラウザの記憶をやめる」、登録が見つからない | IndexedDB、暗号文のキャッシュ、メモリを消す |
| 起動 → 未登録 | IndexedDB に登録がない（消された、退避された） | ペアリングの画面に「以前記憶していた場合は、ブラウザが保存を消しました」を一行添える |

| 時間 | 値 | 起点 | 判定する者 |
| --- | --- | --- | --- |
| 無操作 | 15 分 | 最後の入力（キー、ポインタ、タッチ、スクロール） | ブラウザ |
| 非表示 | 15 分 | `visibilitychange` で hidden になった時刻 | ブラウザ |
| 解除の上限 | 12 時間 | 解除の時刻 | ブラウザと、`S` の期限としてサーバ |
| 登録 | 7 日 | `anchorAt` | サーバ |
| ハード上限 | 14 日 | `anchorAt` | サーバ |
| challenge | 2 分 | 発行 | サーバ |
| 承認の要求 | 5 分（アプリは作成から 10 分で拒否） | 作成 | サーバ、アプリ |
| 登録の完了 | 10 分 | 閲覧端末の作成 | サーバ |
| 自動失効 | 最終使用から 14 日、承認端末の `last_sync_at` から 14 日 | — | サーバ（10 分ごと） |

背景のタブではタイマーが遅れ、凍結したタブは何も実行しない。
ブラウザは期限を時刻で持ち、`visibilitychange`、`pageshow`、`resume`、`focus`、入力のたびに、表示と復号より先に期限を確かめる。
解除を始めた後にロックした場合、遅れて届いた応答は捨てる（試行の番号で区別する）。

## 画面

| 場面 | 表示 |
| --- | --- |
| ペアリングの最初の段 | 「このタブだけ（既定）」「このブラウザを記憶（7 日）」の二択。後者に「パスキーで開きます。共用の PC では選ばないでください」 |
| ペアリングの 4 語の段 | 記憶を選んだ場合、アプリが選んだ期限が 7 日でなければ「アプリで『7 日』を選んでください」 |
| 登録 | パスキーの作成。PRF がなければ「このブラウザはパスキーで開けません。開くたびにアプリで承認します」と続けるかを尋ねる |
| ロックの画面 | 錠前、ブラウザの名前、期限（「10月21日まで」）、主な操作「パスキーで開く」、次に「アプリで承認」「QR コードで開く」、下に「このブラウザの記憶をやめる」 |
| 承認待ち | 2 桁の番号を大きく、残り時間、「取り消す」 |
| 期限の 2 日前から | 上部に「10月21日に記憶が終わります」と「延長」 |
| 期限切れ | 「記憶の期間が終わりました」、「アプリで延長」（ハード上限の前）、「最初からペアリング」 |
| アプリの「ブラウザでも見る」 | ブラウザごとに名前、記憶の有無（錠前のアイコン）、最終使用、期限、「失効」。承認待ちがあれば先頭に「承認待ち」 |
| アプリの承認 | 名前、用途（「開く」か「延長して開く」）、番号の入力欄、「承認」「拒否」 |

| エラー | 表示 | 次の操作 |
| --- | --- | --- |
| パスキーの取り消し、タイムアウト | 「パスキーの確認が取り消されました」 | 「もう一度」 |
| 解除の検証に失敗、signCount の後退 | 「このパスキーでは開けません」 | 「アプリで承認」 |
| 付与の `kcv` が合わない | 「受け取った鍵がこのブラウザの登録と一致しません」 | 要求を中断し、「もう一度」 |
| 失効 | 「このブラウザの登録は解除されました」 | 「ペアリング」 |
| 保存が消えた、`persist()` の拒否で次回に消えた | 未登録の画面の一行 | 「ペアリング」 |
| 機能がサーバで無効 | 「サーバが記憶を停止しました」と保存の消去 | 「ペアリング」 |

**プライベートウィンドウ**：Web の API は、プライベートウィンドウかどうかを確実には示さない（W3C の設計原則は検出の手段を作らないことを求める）。
このため「出さない」は努力目標とし、IndexedDB を開けない、または `navigator.storage.estimate()` の quota が 1 GiB 未満なら記憶の選択肢を出さない。
出した場合でも、選択肢の説明で共用の PC とプライベートウィンドウを避けるよう示し、次回に保存が消えていれば未登録の画面で知らせる。

## 脅威モデル

| 脅威 | 守るもの | 守れないもの |
| --- | --- | --- |
| XSS、改ざんした JS、拡張機能 | ロック中は `BK` がメモリになく、開くにはパスキーの本人確認かアプリでの承認が要る。`BK` と `skI` は取り出し不可で、値を外へ送れない（ページの中では使える） | 解除中は、鍵を使った復号で全期間の記録を読み出せる。ロック中でも `skI` で承認の要求を作れ、利用者が承認すれば開く。PRF の解除の途中なら `prfOut` と `s` を得られる。`BK` は回転しないので、得た平文と、ページが `BK` を使える間の復号を取り消せない |
| 悪意あるサーバ、管理者、D1 の流出 | `s` だけでは `KEK` を作れない（`prfOut` と `wrapped` がない）。`pkI` と付与のすり替えは `regMac`、署名、`kcv` で防ぐ | ページの書き換え（XSS と同じ）。期限と失効の強制。登録の時刻、最終使用、IP などのメタデータ |
| ディスクの盗難、情報窃取マルウェア | `wrapped` は `prfOut` と `s` なしに開けない。`R` だけでは `s` も記録も得られない。承認の要求は利用者が番号を見て承認しない限り通らない | パスキーも得た場合（同期パスキーのアカウントの乗っ取りを含む）、失効まで開ける。`R` で登録の期限などを読み、承認の要求を出せる |
| 共用の PC | 既定はタブだけ。記憶は利用者が選ぶ。ロックと 12 時間の上限 | 記憶を選んだ後に別の人が使う場合、パスキーと本人確認がない限り開けないが、承認の要求を出すことはできる |
| 解除中のノート PC の盗難 | 15 分の無操作か非表示でロック、12 時間で再解除 | ロックまでの間は記録を読める |
| パスキーの紛失 | アプリの承認で開ける。アプリから失効できる | 拾った者は `wrapped` と `R` も持たない限り開けない。持つ場合は上の盗難と同じ |
| 電話の紛失 | ブラウザは失効まで使える。別の端末のアプリから失効できる。承認端末が 14 日同期しなければ自動で失効 | 延長と承認の解除はできなくなる。拾った電話のアプリは `K` を持つ（アプリの端末の失効で対処） |

`BK` の保護の上限は、ペアリング v1 と同じく `BK` が回転しないことで決まる。
v2 の EK（月と種別ごと）に替わると、ブラウザに渡る範囲が付与した期間に限られる（[`key-hierarchy.md`](key-hierarchy.md)）。

## 配信するページの保護

記憶は、ロックを解いたページが鍵を使える時間を延ばす。
改ざんされたページはその間に記録を読めるので、ページに他人のスクリプトが混ざる経路を減らす。

現在の CSP（[`server/src/viewer.ts`](../../server/src/viewer.ts)）：`default-src 'none'`、`script-src` は `/assets/` と `/vendor/` のパスだけ、`style-src 'self'`、`worker-src /vendor/`、`connect-src 'self'` と地図の配信元 2 つ、`img-src 'self' data: blob:`、`frame-ancestors 'none'`、`base-uri 'none'`、`form-action 'none'`。
第三者のスクリプトはない（MapLibre と QR コードの生成も同じ Worker から配信する）。

| 不足 | 影響 | 対策 |
| --- | --- | --- |
| `/admin` と `/pair` が同じオリジン | 両ページのスクリプトが IndexedDB（`wrapped`、`R`、`skI`）を読み、同じ RP ID のパスキーを呼べる。CSP はページごとの規則で、同じオリジンの別のページを隔てない | **ビューアを専用のホストで配信する**（RP ID もそのホスト）。記憶を有効にする条件とする（[未決事項](#未決事項)） |
| Trusted Types がない | DOM への文字列の挿入による XSS を型で止められない | `require-trusted-types-for 'script'; trusted-types 'none'`。MapLibre が必要とするなら名前付きの方針を一つだけ許す（試験で確かめる） |
| SRI がない | `/assets/` と `/vendor/` のファイルが HTML と別に差し替えられても気付けない | ビルドで `<script>`、`modulepreload`、`<link rel="stylesheet">` に `integrity` を付ける。動的な読み込み（MapLibre）は import map の `integrity` で固定する。Worker（MapLibre の worker）には `integrity` の手段がないので、版を含む固定のパスに置き、試験でビルドの成果物のハッシュと照合する。HTML ごと差し替える配信者には効かない |
| `connect-src` に地図の配信元 | 改ざんしたスクリプトがタイルの URL に値を埋めて、配信元のログへ送れる | 残す（地図に必要）。オフライン地図を選べば外部への通信はない |
| WebAuthn の利用を限定していない | 同じオリジンの別のページからパスキーを呼べる | ビューアに `Permissions-Policy: publickey-credentials-get=(self), publickey-credentials-create=(self)`、`/admin` と `/pair` に `=()` |
| 失効時の保存の消去がスクリプト任せ | 改ざんしたページは消去を省ける | 失効の応答に `Clear-Site-Data: "storage"` を付けるか（オフライン地図のキャッシュも消える） |

配信者自身による書き換えは、どれでも防げない。
これは Web 閲覧の信頼の前提（[`web-viewer.md`](../web-viewer.md)）のままである。

## 互換性と機能フラグ

| 相手 | 動作 |
| --- | --- |
| アプリ 0.22〜0.24 | ペアリングは変わらない。claim の応答の `remember` を無視し、期限は 1 時間と 24 時間だけを出すので、ブラウザは記憶せずタブだけで使う。`GET /v1/devices` の追加の欄を無視して閲覧端末を一覧し、既存の経路で失効できる（サーバが連動して `s` を消す）。承認の要求には答えない |
| 新しいアプリと古いサーバ | claim の応答に `remember` がないので 7 日を出さない（古いサーバは 604800 を `400` にする） |
| 古い Worker への巻き戻し | 記憶する閲覧端末の `T` は登録の前から `p:` の形で、登録の後は無効。`R` と `S` は古い Worker が知らないので、記憶したブラウザは何も取得できない（閉じる側に倒れる）。古い Worker の失効もトリガーで `s` を消す |
| 機能フラグ `VIEWER_REMEMBER` | 既定は無効。無効のサーバは `remember` を受理せず、記憶の経路は `404 {"error": "remember disabled"}` を返し、定期処理が既存の登録を失効させる |

migration は列と表の追加とトリガーだけで、古い Worker が読み書きする列の意味を変えない（migration 0007 と同じ方針）。
記憶した閲覧端末も 5 台の上限に数える。

## 形式検証

[`formal/crypto/browser_remember.spthy`](../../formal/crypto/browser_remember.spthy)（`formal/run.sh tamarin`、各実行は 30 秒以内）。
攻撃者は通信路に加えて、次の五つの能力を任意の時点で使える：割り符とトークンの漏洩（悪意あるサーバ、D1 の流出）、サーバの TLS の鍵の漏洩（サーバが要求を読む）、ディスクの複製、パスキーの漏洩、解除中のページの漏洩。
正直なサーバは、失効の後に `s` を返さない。TLS は、サーバの鍵に宛てた要求と、要求ごとの一時鍵に宛てた応答で表す（後で `R` が漏れても記録した応答は開けない）。

| 抽象化 | 内容 |
| --- | --- |
| パスキー | 資格情報ごとの秘密 `cs`（PRF は公開の関数 prf(`cs`, salt)）と署名鍵。認証器は正しいページにだけ答える（オリジンの束縛と本人確認）ので、攻撃者は漏洩の後にだけ使える |
| ペアリング | 証明済み（`browser_pairing.spthy`）として、`BK` は正しいブラウザにだけ届く |
| 番号の照合 | 最も弱い利用者とする。登録したブラウザが承認を待っていれば、`pkE` を見ずに承認する（2 桁はサーバが合わせられる）。QR コードはこれより強いので別に扱わない |
| 失効 | 登録の状態を一つの線形の事実で表し、払い出しと失効がそれを取り合う（D1 の条件付きの一文に当たる）。トリガーや定期処理の正しさは試験で確かめる |
| モデルにないもの | タイマー、ロック、延長、12 時間の上限、ブラウザの消去（ディスクの複製は永久に残るとする）。要求の用途、viewerId、作成時刻と、承認の新しさ（待機中の印は残り続ける）。`T`、`R`、`S` の権限の分離。PRF のない登録。パスキーの PRF の秘密と署名鍵の別々の漏洩 |

| 補題 | 内容 | 結果 |
| --- | --- | --- |
| `executable_prf`、`executable_approval`、`executable_revoke` | 両方の解除と、解除の後の失効に到達する | 成立（到達の確認） |
| `dek_secrecy` | 攻撃者が `BK` を知るのは、その時点より前に、同じ `BK` のどれかの登録で、解除中のページが漏れたか、ディスクとパスキーの両方が漏れたか、ディスクが漏れてアプリが偽の要求に封じた場合だけである。割り符、トークン、TLS の鍵はいつ漏れてもよい | 成立 |
| `dek_secrecy_server` | 同じ `BK` のどの登録でもディスクと解除中のページが先に漏れていなければ、割り符を持ち要求を読めるサーバがパスキーまで得ても `BK` を得られない | 成立 |
| `no_release_after_revoke` | 失効の後に `s` の払い出しはない（帰納法による補助の補題） | 成立 |
| `unlock_auth` | サーバが `s` を返すのは、その登録のパスキーがその challenge に本人確認で署名した場合（またはパスキーが先に漏れた場合）だけで、challenge 一つにつき一回である | 成立 |
| `revocation_effective` | 失効の後は、ディスクをいつ複製した攻撃者も、失効の後にパスキーを得ても `KEK` を得られない。例外は割り符か TLS の鍵の漏洩、解除中のページの漏洩、失効の前のパスキーの漏洩。承認の経路や別の登録から `BK` を得ることは対象外 | 成立 |
| `revocation_scope` | 上の例外からパスキーの事前の漏洩を除く | 期待どおり反例あり（失効の前に `s` を取得しておける） |
| `approval_agreement` | アプリが `BK` を封じる宛先は、登録したブラウザが要求に入れた `pkE` だけである（同じ `BK` のどれかの登録のディスクか解除中のページが先に漏れた場合を除く）。用途や期限の一致は含まない | 成立 |
| `grant_genuine`、`prf_genuine` | どちらの解除でも、ブラウザが受け入れる鍵は登録した `BK` である | 成立 |
| `-D=COOKIEONLY` | `R` だけで `s` を返す | `unlock_auth`、`revocation_effective` に反例。`dek_secrecy` は成立 |
| `-D=NOSHARE` | `KEK` を `prfOut` だけから作る | `revocation_effective` に反例 |
| `-D=NOPRF` | `KEK` を `s` だけから作る | `dek_secrecy` に反例（割り符とディスク）。`dek_secrecy_server` は成立 |
| `-D=NOSIG`、`-D=NOREGMAC` | アプリが署名を、または `regMac` を確かめない | `approval_agreement`、`dek_secrecy_server` に反例（サーバが自分の `pkE` か `pkI` に替える） |
| `-D=NOKCV` | ブラウザが `kcv` を確かめない | `grant_genuine` に反例（サーバが自分の鍵を渡す） |

## 試験

| 試験 | 内容 |
| --- | --- |
| 値のベクタ | `KEK`、`wrapped`、`kcv`、`regMac`、`req`、番号、付与の固定ベクタ。ブラウザとアプリ（Tink）で同じ値 |
| 実ブラウザ（Playwright の仮想認証器） | PRF のある認証器で登録、ロック、解除。PRF のない認証器で承認だけの記憶。`create` で PRF の結果を返さない認証器で `get` に進む |
| 取り出し不可 | 解除後の `BK` と `skI` を `exportKey` できない。IndexedDB に平文の `BK`、`s`、`prfOut`、復号した記録がない |
| 送る値 | unlock の本文に PRF の結果が含まれない |
| サーバの検証 | challenge の再使用、別の用途、期限切れ、別の origin、rpIdHash、UV なし、別の `credId`、署名の改ざん、signCount の後退（非 0 から 0 と同じ値を含む）をそれぞれ拒否する |
| `R` と `S` の範囲 | `R` で batch を取得できない。承認の結果の `sealedSession` は対応する `eE` でだけ開け、`R` だけでは `S` を得られない。`S` で記憶の経路を呼べない。登録が終わった `T` は `401`。`ttl` = 604800 の `T` は登録の前に batch を取得できない |
| 期限 | 7 日、延長の上限 14 日、使っても延びない、`S` は 12 時間と登録の期限を越えない。D1 の時計で判定する |
| 失効の連動 | アプリ、ブラウザ、管理ページ、承認端末の失効、古い Worker の失効のそれぞれで、同じトランザクションで `share` が NULL、`R` と `S` が無効 |
| 競合 | 失効と解除、失効と承認が同時でも、失効を確定した後に `s` の払い出しも付与の受理も確定しない（失効の前に確定した応答が後で届くことは許す） |
| 自動失効 | ハード上限、承認端末の batch が 14 日なし、登録のない 10 分 |
| 承認 | 署名の不一致、`regMac` の不一致、古い作成時刻、別の viewerId、番号の不一致をアプリが拒否する。`kcv` の不一致をブラウザが拒否する |
| ロック | 無操作 15 分、非表示 15 分、12 時間、凍結からの復帰で、表示より先にロックする。ロックの後に届いた解除の応答を捨てる |
| 保存の消失 | IndexedDB を消すと未登録に戻り、一行の案内を出す |
| 互換性 | 0.24 のアプリでのペアリング、一覧、失効。古い Worker への巻き戻しで、登録前と登録後のどちらの記憶するブラウザも取得できない |
| CSP | ビューアの応答に Trusted Types と Permissions-Policy の指示がある。SRI の値がビルドの成果物と一致する |
| 形式検証 | `formal/run.sh tamarin` の期待の表どおり |

## 未決事項

利用者の判断を待つ。表の推奨は設計の相談相手（gpt-6-astra）と合意したものである。

| 項目 | 推奨 |
| --- | --- |
| ビューアの専用ホスト | 記憶を有効にする条件にする。`/admin`、`/pair` と同じオリジンのままでは、IndexedDB とパスキーの RP ID を共有する。ホストの設定はリポジトリの外で行う |
| プライベートウィンドウ | 確実な判定はできないので、上の目安で出さず、説明で避けるよう示す。要件の「出さない」を「努力目標」に改める。厳密に「判定できない環境では出さない」とすると、どのブラウザでも出せなくなる |
| 登録の同意 | ペアリングの期限「7 日」で同意を得る（操作は一度）。`pkI` やパスキーをアプリが個別に承認する方式は、往復が増えるわりに暗号上の利益が小さい |
| QR コードの読み取りでハード上限を起点し直すか | 起点し直さない。14 日を超えたら新しくペアリングする |
| 「14 日使わない」の自動失効 | 残す。現在の値では先にハード上限が効く |
| signCount | 保存値が 0 でなく、新しい値が保存値以下（0 を含む）なら拒否し、アプリの承認に回す。登録時から 0 の資格情報は 0 のままを許す |
| 番号の照合 | 2 桁の入力。3 択から選ぶ方式は当て推量で 1/3 になるので使わない |
| 暗号文のキャッシュ | 最初の版では IndexedDB に置かない。置く場合も失効で消す |
| 失効時の `Clear-Site-Data` | 使わず、スクリプトで記憶の保存だけを消す（オフライン地図を残すため） |
| D1 の復元 | 復元の手順に、記憶の登録をすべて失効させる操作を加える |
