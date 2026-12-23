# 快速分類的離線比較

## 先固定題目和計分方式

只讀專案內的兩套合成圖片。示範組 12 張曾用於開發。獨立組是另一張全新生成的四乘四合成圖，模型未參與產圖、裁切和標註。依水平和垂直等分格取樣，列優先，固定以四捨五入決定分界。來源 `fixtures/eval/quick-scenes-16.png` 的 SHA-256 為 `6282c4e1a8cd86c5863babd4958916a65745e2e5314faf061cfd484976e23a15`。所有合成圖都只做整圖分類，不做人物辨識。

|組別|人工指定類別（從左到右）|
|---|---|
|示範 1|transport, plants, landscape, transport|
|示範 2|food, landscape, pets, travel|
|示範 3|plants, transport, food, landscape|
|獨立 1|transport, food, landscape, pets|
|獨立 2|travel, documents, architecture, plants|
|獨立 3|transport, food, events, art|
|獨立 4|people, landscape, other, other|

倫敦地標算旅行，渡輪算交通。螺栓與洗手台用來檢查「其他」圖是否被誤預選，分開計算。其餘兩組分別計算第一名與前二名命中數、預選數及錯誤預選數。單一主題標註有主觀性。不得以這兩組代替實際使用者圖庫的準確率。

使用與示範相同的已釘選 SigLIP2 SO400M ONNX CPU 模型與內建 `by-content-12` 英文分類。三個方法共用影像向量、`_scores`、`route_embedding`、原有溫度、信心與差距門檻。「其他」仍只用於回退。名稱和描述均取自既有分類設定。禁止加入題目特有的提示詞。

- A 保留 ClassDef.prompt 的單一原始向量。
- B 對 A、`a photo of {name}`、`a photo of {description}`、`an image mainly showing {name}` 各自做 L2 正規化，取平均再正規化。
- C 將既有描述按逗號、冒號、and、or 拆分，忽略空片語，前置 `a photo of`。用與 B 相同的平均方式合併片語。B 與片語向量各半，最後正規化。

採用新方法至少需要獨立組的前二名命中改善、兩組的首選和前二名均無下降，且沒有增加錯誤預選或把類別外的題目預選。若均無達標，保留 A。若多個方法達標，優先看獨立組前二名，再看首選，其次看推論成本。此門檻只決定是否值得進一步驗證。
