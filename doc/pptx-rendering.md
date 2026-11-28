# PowerPoint をどう読んで、どう図を描いているか（解説）

.pptx ファイルを開いてから、スライドが画面に描かれるまでを順に追う読み物です。
「どの要素をどこから読むか」の早見表・再現しないものの一覧は [`pptx.md`](pptx.md) にあります。こちらは、なぜそうしているか・数値がどう変わっていくかを、サンプル `samples/システム構成図.pptx` の 1 枚目を例に説明します。

コードは主に次の 3 つです。

| ファイル | 役割 |
| --- | --- |
| `src/lib/pptx.ts` | zip と XML を読み、スライドごとの HTML を組み立てる（図形の種類ごとの処理、継承、読む順） |
| `src/lib/pptxDraw.ts` | 見た目の計算だけ（色・塗り・線・形・コネクタの折れ点・文字の書式）。DOM に触らない純粋な関数 |
| `src/index.css` の `PowerPoint` の節 | HTML に書いた CSS 変数から、実際に描く |

## 1. 全体の流れ

```
.pptx のバイト列（Rust の read_document_bytes）
  └─ src/lib/document.ts  kind === "pptx"（pptx.ts は開くときだけ動的 import）
       └─ pptxToHtml(bytes)
            ├─ JSZip で zip を開き、必要な XML だけ DOMParser で読む（Package クラスがキャッシュ）
            ├─ presentation.xml のスライドの一覧の順に、1 枚ずつ:
            │    ├─ スライド → レイアウト → マスター → テーマ を関係ファイル（_rels）でたどる
            │    ├─ マスター・レイアウトの飾りの図形（decoHtml）
            │    ├─ スライドの図形（childBlocks → shapeBlocks。図形の種類ごとに HTML 片を作る）
            │    ├─ 背景（background）と発表者ノート（notesHtml）
            │    └─ <section class="slide"> … </section>
            ├─ DOMPurify で無害化 → 段落に data-para の番号 → 画像の src を戻す
            └─ html・本文テキスト（版の判定用）・警告・blob URL を返す
  └─ src/components/Viewer.tsx  HTML をそのまま描画（クラス pptx-layout か pptx-cards）
       └─ index.css が CSS 変数を読んで、位置・大きさ・色・形を描く
```

### なぜ画像にせず、HTML と CSS で描くのか

このアプリはスライドの **文字にノートを付ける** ので、文字が DOM の文字として選べる必要があります。PDF は pdf.js がページを画像に描けるので、画像の上に透明な文字を重ねています。PowerPoint を画像にするには描画エンジン（LibreOffice など）を同梱する必要があるので、XML を読んで HTML の箱として並べています。

もう 1 つ大事な制約があります。ノートの位置（アンカー）と、資料が変わったかどうかの判定（`sha256`）は、**DOM の文字（`textContent`）** から作っています。見た目を良くしようとして DOM の文字を足したり並べ替えたりすると、今あるノートがすべて「古い版のノート」になってしまいます。そのため、この変換は全体を通して次の約束を守っています。

- 位置・大きさ・色・書式は **CSS 変数と data 属性だけ** で持つ。DOM の文字には何も足さない
- DOM の並びは **読む順**（タイトル → 上から・左から）。見た目の重なり順は z-index で表す
- 画像の `alt` は空。`[画像: 説明]` のような目印や、マスターの飾りの文字は CSS の `content: attr(...)` で表示する（DOM の文字ではない）

この約束のおかげで、同じ HTML を CSS だけで「図」と「文字のカード」の 2 通りに表示できます（13 章）。

## 2. .pptx の中身

.pptx は、XML ファイルを集めた zip です（Office Open XML の PresentationML と、図形を表す DrawingML）。拡張子を .zip に変えて展開すると中が見られます。

```
[Content_Types].xml
_rels/.rels
ppt/presentation.xml                 ← スライドの一覧・スライドの大きさ・既定の文字の書式
ppt/_rels/presentation.xml.rels      ← presentation.xml から各スライドへのリンク
ppt/slides/slide1.xml                ← スライドの図形
ppt/slides/_rels/slide1.xml.rels     ← slide1 から レイアウト・発表者ノート・画像 へのリンク
ppt/slideLayouts/slideLayout2.xml    ← レイアウト（「タイトルとコンテンツ」など）
ppt/slideMasters/slideMaster1.xml    ← マスター（全スライド共通の飾り・文字の書式）
ppt/theme/theme1.xml                 ← テーマ（色・線の太さ）
ppt/notesSlides/notesSlide1.xml      ← 発表者ノート
ppt/media/image-2-1.png              ← 画像
ppt/charts/chart1.xml                ← グラフ（このアプリでは目印だけ）
```

### 関係ファイル（_rels）でたどる

XML どうしはファイル名を直接書かず、**関係 ID（`r:id="rId2"` など）** で参照します。ID からファイルを引く表が、同じフォルダの `_rels/<ファイル名>.rels` です。

```xml
<!-- ppt/slides/_rels/slide1.xml.rels -->
<Relationship Id="rId1" Type=".../slideLayout" Target="../slideLayouts/slideLayout2.xml"/>
<Relationship Id="rId2" Type=".../notesSlide"  Target="../notesSlides/notesSlide1.xml"/>
```

`Target` は **rels を持つファイルからの相対パス** です。`Package.rels()` が rels を読み、`resolvePart()` が `../` をたどって zip の中のパスにします。外部へのリンク（`TargetMode="External"`）は読みません。

1 枚のスライドを描くのに、次の順でたどります（`pptxToHtml`）。

1. `presentation.xml` の `<p:sldIdLst>` の順がスライドの順。`<p:sldId id="256" r:id="rId2">` の `id`（256）は、スライドを並べ替えても変わらない **スライド ID** で、ノートのアンカーはこれでスライドを探す
2. `presentation.xml.rels` で `rId2` → `slides/slide1.xml`
3. スライドの rels で、種類が `/slideLayout` のもの → レイアウト（`relOfType`）
4. レイアウトの rels で `/slideMaster` → マスター
5. マスターの rels で `/theme` → テーマ

画像は、図形の `<a:blip r:embed="rId3">` を、**その図形が書かれているファイルの rels** で引きます。マスターのロゴならマスターの rels です（`Ctx.part` が「いま読んでいるファイル」を持っている）。

## 3. 単位

PowerPoint の XML の数値は、ほとんどが整数で書かれています。単位を知らないと読めません。

| 何 | 単位 | 例 |
| --- | --- | --- |
| 長さ・位置 | EMU（English Metric Unit）。1pt = 12,700 EMU、1 インチ = 914,400 EMU | `cx="9144000"` = 720pt = 10 インチ |
| 文字の大きさ | 1/100 pt | `sz="1400"` = 14pt |
| 角度 | 1/60,000 度 | `rot="5400000"` = 90 度 |
| 割合 | 1/100,000（100000 = 100%） | `lumMod val="75000"` = 75% |
| 画像の切り抜き | 1/1,000 % | `srcRect l="10000"` = 左を 10% 切る |

このアプリは、XML から読んだ長さを **pt** に直して扱います（`EMU_PER_PT = 12700`）。サンプルのスライドは `<p:sldSz cx="9144000" cy="5143500"/>` なので、720pt × 405pt（16:9）です。

## 4. 継承: スライドに書いていないことは、レイアウト・マスターに書いてある

PowerPoint の読み込みでいちばん大事な考え方です。スライドの XML には、**利用者が変えたところしか書かれていない** ことが多く、残りは上の階層から受け継ぎます。

```
スライド  →  レイアウト  →  マスター  →  テーマ / presentation.xml の既定
（個別）     （型ごと）      （全体共通）    （色・線・文字の既定）
```

| 受け継ぐもの | たどる順 | コード |
| --- | --- | --- |
| プレースホルダーの位置・大きさ | スライド → レイアウトの同じプレースホルダー → マスターの同じプレースホルダー | `boxOf`、`findPh` |
| 文字の書式（大きさ・色・太字・揃え） | 文字の範囲 → 図形の `lstStyle` → レイアウト・マスターの同じプレースホルダーの `lstStyle` → マスターの `txStyles` → `presentation.xml` の `defaultTextStyle` | `textSources`、`levelStyle` |
| 文字の枠（余白・縦位置・折り返し） | スライド → レイアウト → マスターの `bodyPr` | `bodyAttrs` |
| 背景 | スライド → レイアウト → マスターの `<p:bg>` | `background` |
| テーマの色の呼び名（`bg1` → `lt1` など） | スライド → レイアウトの `clrMapOvr`、無ければマスターの `clrMap` | `parseTheme` |
| 飾りの図形（ロゴ・帯） | マスター・レイアウトの、プレースホルダー以外の図形。`showMasterSp="0"` なら出さない | `decoHtml` |

### プレースホルダーの対応づけ

「タイトル」「本文」のような入れ物を **プレースホルダー** と呼びます。スライドの `<p:ph type="title" idx="101"/>` が、レイアウト・マスターのどの図形を受け継ぐかは、`findPh` が次の順で探します。

1. 同じ `idx` の図形
2. 同じ `type` の図形（`type` が無ければ本文 `body` とみなす。`title` と `ctrTitle`（中央揃えのタイトル）は同じものとして扱う）

### 例: 文字の大きさがどこから来るか

サンプルの「Web サーバー」の図形はプレースホルダーではなく、文字の範囲に `sz="1400"` と色が直接書いてあります。一方、段落には何も書いていないので、`presentation.xml` の `defaultTextStyle` の `lvl1pPr` の `sz="1800"` と `schemeClr val="tx1"`（→ `dk1` → 黒）を受け継ぎます。出力では、段落に `--fs:18;--c:#000000`、その中の span に `--fs:14;--c:#ffffff` が付き、CSS 変数は内側が勝つので 14pt の白で描かれます（5 章）。

## 5. 1 つの図形を追う: 「Web サーバー」

`slide1.xml` の中の、角丸四角形の XML です（読みやすく整形）。

```xml
<p:sp>
  <p:nvSpPr><p:cNvPr id="4" name="Text 2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
  <p:spPr>
    <a:xfrm><a:off x="2926080" y="1097280"/><a:ext cx="1828800" cy="822960"/></a:xfrm>
    <a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 11111"/></a:avLst></a:prstGeom>
    <a:solidFill><a:srgbClr val="335599"/></a:solidFill>
    <a:ln w="12700"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:ln>
  </p:spPr>
  <p:txBody>
    <a:bodyPr wrap="square" anchor="ctr"/>
    <a:p><a:pPr algn="ctr"><a:buNone/></a:pPr>
      <a:r><a:rPr sz="1400" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Web サーバー</a:t></a:r>
    </a:p>
  </p:txBody>
</p:sp>
```

`shapeBlocks` の `case "sp"` が、これを次のように変換します。

**位置と大きさ（`boxOf` → `boxVars`）**

| | EMU | pt（÷12,700） | スライドに対する %（幅 720pt・高さ 405pt） |
| --- | --- | --- | --- |
| x | 2,926,080 | 230.4 | 32 |
| y | 1,097,280 | 86.4 | 21.333 |
| 幅 | 1,828,800 | 144 | 20 |
| 高さ | 822,960 | 64.8 | 16 |

位置を **%** にするのは、表示欄の幅が変わってもスライドの中での位置が変わらないようにするためです。

**形（`presetGeom`）**: `roundRect` は CSS の `border-radius` で描きます。角の丸みの調整値 `adj` = 11111 は「短い辺に対する割合」（11.111%）なので、半径は 0.11111 × min(144, 64.8) = 7.2pt。

**塗りと枠線（`fillOf`・`lineOf`）**: `--fill:#335599`、枠線は `w="12700"` = 1pt で `--ln:#333333;--lw:1`。

**文字の枠（`bodyAttrs`）**: 余白は書いていないので既定（左右 91,440 EMU = 7.2pt、上下 45,720 EMU = 3.6pt）。`anchor="ctr"` で縦方向の中央（`data-va="ctr"`）。

**文字（`paragraphs` → `runs`）**: 段落ごとに `<p>`、文字の範囲（`<a:r>`）ごとに `<span>`。範囲の書式は `runStyleOf` で `--fs:14;--c:#ffffff;--fw:700`。

出力（実際に `pptxToHtml` に通した結果）:

```html
<div class="sh" style="--x:32;--y:21.333;--w:20;--h:16;--z:4;--fill:#335599;--ln:#333333;--lw:1;--rad:7.2;" data-geo="roundRect">
  <div class="sh-tx" style="--il:7.2;--it:3.6;--ir:7.2;--ib:3.6;" data-va="ctr">
    <p style="--fs:18;--c:#000000;" data-al="ctr" data-para="2">
      <span style="--fs:14;--c:#ffffff;--fw:700;">Web サーバー</span>
    </p>
  </div>
</div>
```

CSS 側（`index.css`）は、これをこう描きます。

```css
.pptx-layout .sh {
  position: absolute;
  left: calc(var(--x) * 1%);  top: calc(var(--y) * 1%);
  width: calc(var(--w) * 1%); height: calc(var(--h) * 1%);
  z-index: var(--z);
  background: var(--fill, none);
}
.pptx-layout .sh[style*="--ln"]:not([data-geo="path"]) {
  border: max(1px, calc(var(--lw) * var(--pt))) solid var(--ln);
}
.pptx-layout .sh[data-geo="roundRect"] { border-radius: calc(var(--rad) * var(--pt)); }
.pptx-layout .slide-canvas :is(p, li, h2, span, td) {
  font-size: calc(var(--fs) * var(--fsc, 1) * var(--pt));
  color: var(--c);
}
```

`--pt` は「1pt を画面で何 px にするか」です（13 章）。

## 6. 色

DrawingML の色は、直接の RGB のほかに **テーマの色の名前** で書かれることが多く、さらに明るさの調整が付きます。

```xml
<a:solidFill>
  <a:schemeClr val="accent1">
    <a:lumMod val="75000"/>
  </a:schemeClr>
</a:solidFill>
```

`colorOf` は次の順に解決します。

1. **色の種類**: `srgbClr`（RGB）、`schemeClr`（テーマの色）、`sysClr`（OS の色。`lastClr` を使う）、`prstClr`（`red` などの名前）、`scrgbClr`・`hslClr`
2. **テーマの色の名前を引く**: `schemeClr val="tx1"` なら、まず呼び名の対応表（マスターの `<p:clrMap tx1="dk1" …/>`）で `tx1` → `dk1`、次にテーマの `<a:clrScheme>` で `dk1` → `000000`。背景の暗いレイアウトでは、`clrMapOvr` で `tx1` を明るい色（`lt1`）に振り替えて、同じ「文字の色」が白になるようにしていることがある
3. **調整を順に掛ける**: `lumMod`（明るさを掛ける）・`lumOff`（明るさを足す）・`satMod`（彩度）は HSL に直して計算し、`tint`（白に寄せる）・`shade`（黒に寄せる）は RGB で計算、`alpha` は透明度

例: Office テーマの `accent1` は `4472C4`。`lumMod 75000` は HSL の明るさ L を 0.75 倍にするので、L が 0.518 → 0.388 になり、`colorOf` の結果は `#2f5597`。PowerPoint の色の選択肢で `accent1` を 1 段暗くした色と同じ値になります。

## 7. 塗りと枠線

**塗り（`fillOf`）** は図形の `spPr` の子を見ます。

| 要素 | CSS |
| --- | --- |
| `noFill` | 塗らない |
| `solidFill` | 色 |
| `gradFill` | `linear-gradient(...)`。PowerPoint の角度は「右向きが 0 度・時計回り」、CSS は「上向きが 0 度」なので 90 度足す。円形などのグラデーションも線形で近似 |
| `pattFill`（模様） | 前景の色で塗る |
| `blipFill`（画像で塗る） | 画像の blob URL を `--img` に入れ、`background` で敷く |

`spPr` に塗りが無いときは、図形の `<p:style>` の `fillRef` を見ます。PowerPoint で挿入した図形は、ここにテーマの色の参照だけが書いてあることが多いです（`styleRefColor`）。

**枠線（`lineOf`）** も同じで、`spPr/a:ln` → 無ければ `p:style/lnRef`。太さが書いていなければ、テーマの線のスタイル一覧 `lnStyleLst` から `lnRef idx` 番目の太さを使います（Office 2013 以降の既定は 0.5pt・1pt・1.5pt）。

## 8. 図形の形

`prstGeom prst="…"` には 180 を超える既定の形がありますが、よく使うものだけを描き、残りは四角にしています（`presetGeom`）。描き方は 2 通りです。

- **CSS だけで描ける形**: 四角（`rect`）・角丸（`roundRect`。`border-radius`）・楕円（`ellipse`。`border-radius: 50%`）。枠線も `border` で描く
- **それ以外**: 0〜1 の正方形の中の座標で SVG のパスを作る。三角・ひし形・矢印・五角形・星・円柱（`can`）など

SVG はこう置きます。

```html
<svg class="sh-geo" viewBox="0 0 1 1" preserveAspectRatio="none">
  <path d="M0 0.12 C0 -0.04 1 -0.04 1 0.12 L1 0.88 …" style="--sf:#4a8f5c;--ln:#333333;--lw:1"></path>
</svg>
```

- `viewBox="0 0 1 1"` と `preserveAspectRatio="none"` で、0〜1 の座標が **図形の箱いっぱいに縦横別々に伸びる**。形を図形の大きさごとに計算し直さなくてよい
- 縦横別々に伸ばすと線の太さもゆがむので、`vector-effect: non-scaling-stroke` で線の太さだけは伸ばさない
- 調整値で形が変わるもの（平行四辺形の傾き、五角形の矢印の先の長さなど）は、`adj` と図形の縦横比から座標を計算する

**自由図形（`custGeom`）** は、パスの命令（`moveTo`・`lnTo`・`cubicBezTo`・`quadBezTo`・`close`）を SVG の `M`・`L`・`C`・`Q`・`Z` にそのまま置き換えます。座標はパスの `w`・`h` で割って 0〜1 にします（`customGeom`）。

**反転（`flipH`・`flipV`）** は、SVG に `data-fh`・`data-fv` を付け、CSS の `scale: -1 1` で裏返します。**回転（`rot`）** は図形の箱ごと CSS の `rotate` で回します。

## 9. 線と矢印

線（`prst="line"` の図形と、コネクタ `cxnSp`）は箱ではなく **折れ点の列** として扱います（`connectorPoints`）。

線の図形の箱は「始点と終点を対角に持つ四角」で、反転で向きが変わります。サンプルの「利用者 → Web サーバー」の矢印です。

```xml
<a:xfrm flipV="1"><a:off x="2194560" y="1508760"/><a:ext cx="731520" cy="868680"/></a:xfrm>
<a:prstGeom prst="line"/>
<a:ln w="25400"> … <a:tailEnd type="triangle"/></a:ln>
```

1. 箱を pt にする: 左上 (172.8, 118.8)、大きさ 57.6 × 68.4
2. 直線の折れ点は箱の中の (0, 0) と (1, 1)。`flipV` なので縦を反転して (0, 1) と (1, 0)
3. スライド上の座標にする: 始点 (172.8, 187.2) → 終点 (230.4, 118.8)。左下から右上へ向かう線（楕円の右端から、Web サーバーの左端の中央へ）
4. 回転があれば、箱の中心を軸に折れ点を回す

カギ線（`bentConnector3`）は、折れ点が (0, 0) → (k, 0) → (k, 1) → (1, 1) の 4 点です（k は調整値。既定は 0.5）。

描くのは、**折れ点の間ごとに 1 本の細い div を回したもの** です（`lineHtml`）。

```html
<div class="sh-line" style="--z:8;--lw:2;--c:#333333">
  <div class="sh-seg" style="--x1:172.8;--y1:187.2;--len:89.422;--ang:-49.899deg" data-tail="tri"></div>
</div>
```

- 長さ = √(57.6² + 68.4²) ≈ 89.422pt、角度 = atan2(-68.4, 57.6) ≈ -49.9 度
- CSS では、幅 `--len`・高さ `--lw` の帯を、始点 `--x1`・`--y1` に置き、左端を軸（`transform-origin: 0 50%`）に `--ang` だけ回す
- 矢印の先（`headEnd`・`tailEnd`）は、線分の端の `::before`・`::after` を三角形に切り抜いて（`clip-path: polygon(...)`）重ねる。丸い先は `clip-path: circle(40%)`
- 破線は `repeating-linear-gradient` で帯を点線にする

座標も長さも pt で持っているので、線もほかの図形と同じく `--pt` だけでスライドと一緒に伸び縮みします。

## 10. グループ

グループ（`grpSp`）の中の図形の座標は、スライドの座標ではなく **グループの中の座標（子の座標系）** です。グループの `xfrm` には、外から見た位置と大きさ（`off`・`ext`）と、中の座標系での位置と大きさ（`chOff`・`chExt`）が両方書いてあります。

```
拡大率  sx = ext.cx / chExt.cx      sy = ext.cy / chExt.cy
スライド上の x = off.x + (子の x - chOff.x) × sx
```

グループが入れ子になっていても、外側の変換を内側へ掛け合わせていけばよいので、`Ctx.xf`（`ox`・`oy`・`sx`・`sy`）として持ち回り、`boxOf` で最後に 1 回だけ掛けます。

グループが回転しているときは、中の図形を `<div class="sh-grp">` で包み、グループの中心（`--ox`・`--oy`）を軸にまとめて回します。

## 11. 文字

**段落と箇条書き（`paragraphs`・`parasHtml`）**

- 段落（`<a:p>`）ごとに 1 つの要素。空の段落は出さない
- 箇条書きにするかは、段落の `buNone`・`buAutoNum`（番号）・`buChar`（記号）と、プレースホルダーの種類（本文・コンテンツは既定で箇条書き）で決める
- 段落のレベル（`lvl`）で `<ul>` を入れ子にする
- タイトルのプレースホルダーは `<h2>`（スライドの一覧に出すタイトルにもなる）
- 改行（`<a:br>`）は `<br>`。本文テキストでは空白にする

**書式の優先順（`levelStyle`）**: 4 章の順に並べた「書式の手がかり」のリストを前から見て、**まだ決まっていない項目だけ** を埋めていきます。各手がかりは `<a:lvl1pPr>`〜`<a:lvl9pPr>` を持つ要素で、段落のレベルに合う `lvlNpPr` の `defRPr`（既定の文字の書式）を読みます。結果は段落の要素に CSS 変数で付けます。文字の範囲に直接書いた書式は、その中の `<span>` に付けます。CSS 変数は親から子へ受け継がれ、内側で書けば上書きされるので、PowerPoint の継承と同じ形になります。

**文字の枠（`bodyAttrs`）**: 余白（`lIns` など）は padding、`anchor`（上・中央・下）は flex の `justify-content`、`wrap="none"` は `white-space: nowrap`、縦書き（`vert`）は `writing-mode: vertical-rl`。「はみ出したら縮小」の `normAutofit fontScale` は、PowerPoint が保存したときの縮小率を `--fsc` として文字の大きさに掛けます。

**再現していないもの**: テーマのフォント、行間・段落の前後の間隔、箇条書きの記号の種類と字下げの幅。フォントは表示側の `Yu Gothic UI` などで、文字の幅も PowerPoint とは違うので、折り返しの位置はずれることがあります。

## 12. 読む順と重なり順

XML の図形の並び（`spTree` の中の順）は **重なり順**（後ろのものほど手前）で、読む順とは限りません。後から足したタイトルが最後にあったりします。

そこで `childBlocks` は、図形ごとの HTML 片を作ったあと、**タイトルを先頭に、残りを上から・左から** に並べ替えて DOM に入れます。重なり順は、XML の順に振った `--z` を z-index にして保ちます。

サンプルの出力を見ると、DOM の順（読む順）と `--z`（重なり順）が別々になっています。

```
--z:2   システム構成図（タイトル）
--z:4   Web サーバー        ← y = 21.333%
--z:6   会員 DB             ← y = 21.333%（Web サーバーより右）
--z:13  HTTPS（線のラベル）
--z:8   矢印 …
--z:3   利用者（ブラウザ）   ← y = 39.111%
…
```

マスター・レイアウトの飾り（このサンプルではレイアウト `slideLayout2.xml` にある上端の帯）は、スライドの図形より先に作るので、いちばん小さい `--z` になって奥に描かれます。飾りの文字は DOM に入れず `data-deco` 属性に入れ、`::after { content: attr(data-deco) }` で表示します（本文テキストに混ざらないように）。

## 13. 表示: 1 つの CSS 変数で全体を伸び縮みさせる

スライドの箱（`.slide-canvas`）は、スライドの大きさを pt で持っています。

```html
<div class="slide-canvas" style="--sw:720;--shh:405;--bg:#ffffff">
```

```css
.pptx-layout .slide-canvas {
  container-type: inline-size;        /* 子から自分の幅を cqw で参照できるようにする */
  --pt: calc(100cqw / var(--sw));     /* 1pt = スライドの幅 ÷ 720 */
  aspect-ratio: var(--sw) / var(--shh);
  position: relative;
}
```

- 位置・大きさは % なので、そのままスライドの幅に合わせて動く
- 長さ（枠線・角丸・余白・線の座標）と文字の大きさは pt なので、`× var(--pt)` で px にする
- 表示欄の幅を変えても、JavaScript で計算し直さず CSS だけでスライド全体が伸び縮みする（PDF の `--total-scale-factor` と同じ考え方。PDF は JavaScript で 1 つの変数を書き換え、PowerPoint は container query の `cqw` を使う）
- 細くなりすぎた線が消えないよう、枠線は `max(1px, …)`

**「図」と「文字」の切り替え**: 同じ HTML に、外側のクラス `pptx-layout` か `pptx-cards` を付け替えるだけです。文字のカードでは、位置の箱（`.slide-canvas`・`.sh`・`.sh-tx`）を `display: contents` にして **箱が無いものとして** 中身を上から流し、線・図形の形・画像・飾りは `display: none` にします。DOM は同じなので、どちらの表示でも選べる文字・付けたノートは同じです。

## 14. 画像

- zip の中の画像を `Blob` にして `URL.createObjectURL` で **blob URL** を作る（`Package.image`）。HTML に画像のデータを直接埋め込まない
- 同じ画像（マスターのロゴなど、全スライドに出るもの）は 1 つの URL を使い回す
- 表示できるのは PNG・JPEG・GIF・BMP・WebP・SVG。EMF・WMF・TIFF（Windows の図でよく使われる）は、ブラウザで表示できないので目印だけにして警告を出す
- 切り抜き（`srcRect`）は、画像を箱より大きく置いて、はみ出した分を `overflow: hidden` で隠す（`--cl`・`--ct`・`--cw`・`--ch`）
- 資料を閉じたら、作った blob URL を解放する（`disposeDoc`）

**無害化との関係**: 組み立てた HTML は、最後に DOMPurify で無害化します（資料の文字から危ない HTML ができないように）。ところが DOMPurify は `blob:` の `src` を消してしまうので、画像はいったん `data-src` に入れて無害化を通し、その後で **自分が作った URL だけ** を `src` に戻しています。

**読み込み直したときの比較**: 外部で資料が保存されると読み込み直しますが、blob URL は毎回変わります。表示内容が本当に変わったかは、URL を zip の中の画像の名前に置き換えた `viewKey` で比べます（同じなら描き直さない）。

## 15. 表・SmartArt・グラフ

`graphicFrame` は、中身の種類（`graphicData` の `uri`）で分かれます。

- **表**（`a:tbl`）: `<table>` にする。結合セル（`gridSpan`・`rowSpan`）は `colspan`・`rowspan`、セルの塗りは `--cf`。表のスタイル（テーマの縞模様など）は再現しない
- **SmartArt**（`…/diagram`）: 図の形は描かず、データ部分（`dm` の関係 ID の先の XML）から文字だけを取り出して箇条書きにする
- **グラフ**（`…/chart`）・その他の埋め込み: `[グラフ]` のような目印だけ
- `mc:AlternateContent` は、新しい機能の図形（`Choice`）と古い PowerPoint 向けの代わり（`Fallback`）の両方が入っているもので、`Choice` を優先して読む

## 16. 自分で確かめる

**XML を見る**

```bash
cp "samples/システム構成図.pptx" /tmp/s.zip && unzip -o /tmp/s.zip -d /tmp/s
```

`ppt/slides/slide1.xml` を整形して読むと、この文書の例がそのまま見られます。

**変換結果の HTML を見る**: 変換は jsdom の上でも動くので、テストと同じ形で試せます。

```ts
// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { pptxToHtml } from "./pptx";

it("見るだけ", async () => {
  const b = readFileSync("samples/システム構成図.pptx");
  const r = await pptxToHtml(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  console.log(r.html.split("</section>")[0].replace(/></g, ">\n<"));
});
```

（jsdom では blob URL を作れないので、画像は data URL になります。）

**実際の画面で見る**: `run-document-memo-kakikomi` スキルのドライバで、`click "図" nav` / `click "文字" nav` で表示を切り替えられます。

**テスト**

- `src/lib/pptxDraw.test.ts`: 色・塗り・線・形・コネクタ・書式の優先順（純粋な関数なので XML の断片を渡して確かめる）
- `src/lib/pptxLayout.test.ts`: テーマ・マスター・レイアウト・グループ・画像・コネクタを含む .pptx を JSZip で組み立てて、出力の CSS 変数を確かめる
- `src/lib/pptx.test.ts`: 読む順・アンカー

## 17. 新しい形・機能を足すときは

- **既定の形を増やす**: `presetGeom` に `case` を足し、0〜1 の座標で `poly(...)` か SVG のパスを返す。調整値があれば `a(既定値)` で読む。`pptxDraw.test.ts` に形のテストを足す
- **書式を増やす**（下線の種類・文字の間隔など）: `runStyleOf` で読み、`TextStyle` に項目を足し、`styleVars` で CSS 変数にし、`index.css` で使う。`levelStyle` の埋める項目のリストにも足す
- **どちらの場合も、DOM の文字を変えない**。文字を足す・並べ替えると、既存のノートが古い版になる（1 章）。変える前後で `samples/プロジェクト報告.pptx` の本文テキストと段落の番号が同じか確かめる
