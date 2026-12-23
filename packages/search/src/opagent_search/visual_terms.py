"""Query-only vocabulary for image retrieval (ADR-0065).

Whole jieba words only. These are neither index synonyms nor tags. A partial match must never
activate the new image-only phrase route, especially for names, quantities or unknown compounds.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass


def _terms(rows: dict[str, str]) -> dict[str, str]:
    return {word: value for aliases, value in rows.items() for word in aliases.split()}


_SUBJECTS = _terms(
    {
        "慢跑": "jogging",
        "散步": "walking",
        "騎車": "cycling",
        "路人": "pedestrians",
        "人群": "crowd",
        "橘子 桔子 柳橙 甜橙 橙子": "oranges",
        "柑橘": "citrus fruit",
        "香蕉": "bananas",
        "蘋果": "apples",
        "檸檬": "lemons",
        "鳳梨 菠蘿": "pineapple",
        "芒果": "mangoes",
        "草莓": "strawberries",
        "西瓜": "watermelon",
        "葡萄": "grapes",
        "櫻桃": "cherries",
        "櫻花": "cherry blossoms",
        "櫻花樹": "cherry blossom tree",
        "桃花": "peach blossoms",
        "梅花": "plum blossoms",
        "荷花 蓮花": "lotus flowers",
        "鬱金香": "tulips",
        "向日葵 向陽花": "sunflowers",
        "繡球花": "hydrangeas",
        "玫瑰 玫瑰花": "roses",
        "油菜花": "rapeseed flowers",
        "花海": "field of flowers",
        "楓葉": "maple leaves",
        "楓樹": "maple trees",
        "紅葉 秋葉": "autumn leaves",
        "日出 朝陽": "sunrise",
        "落日": "sunset",
        "晚霞": "sunset sky",
        "朝霞": "sunrise sky",
        "雲海": "sea of clouds",
        "白雲": "white clouds",
        "彩虹": "rainbow",
        "月亮 滿月": "moon",
        "星空": "starry sky",
        "銀河": "milky way",
        "極光": "aurora",
        "海浪 浪花": "ocean waves",
        "瀑布": "waterfall",
        "燈塔": "lighthouse",
        "風車": "windmill",
        "燈籠": "lanterns",
        "紅燈籠": "red lanterns",
        "天燈": "sky lanterns",
        "路燈": "street lights",
        "霓虹燈": "neon lights",
        "煙火秀": "fireworks",
        "雨傘": "umbrella",
        "水坑": "puddle",
        "倒影": "reflection",
        "水面": "water surface",
    }
)
_PLACES = _terms(
    {
        "山上 山裡 山中 山景 山區 滿山 群山": "mountains",
        "山頂 山巔": "mountaintop",
        "山谷": "valley",
        "湖邊 湖畔": "lakeside",
        "河邊 河畔": "riverside",
        "海岸 海岸線": "coast",
        "竹林": "bamboo forest",
        "花園": "garden",
        "田野": "field",
        "稻田": "rice field",
        "茶園": "tea plantation",
        "小巷 巷子 巷弄": "alley",
        "街景 街上 滿街 街": "street",
        "盤子": "plate",
        "老街": "old street",
        "市場 市集": "market",
        "桌上 桌子": "table",
    }
)
_PREPOSITIONS = {
    "street": "on a street",
    "old street": "on an old street",
    "alley": "in an alley",
    "mountains": "on mountains",
    "mountain": "on a mountain",
    "mountaintop": "on a mountaintop",
    "table": "on a table",
    "plate": "on a plate",
    "lake": "by a lake",
    "river": "by a river",
    "beach": "on a beach",
    "coast": "on the coast",
    "market": "at a market",
    "night market": "at a night market",
    "lakeside": "by a lake",
    "riverside": "by a river",
    "forest": "in a forest",
    "park": "in a park",
}
_MODIFIERS = _terms(
    {
        "盛開 綻放": "blooming",
        "掛 掛滿 懸掛": "hanging",
        "整排": "a row of",
        "一盤": "a plate of",
        "一籃": "a basket of",
        "一堆": "a pile of",
        "雨天 下雨 下雨天 雨中": "rainy",
        "陰天": "cloudy",
        "晴天": "sunny",
        "霧 霧中 起霧 大霧 霧濛濛 霧濛濛的": "foggy",
        "熱鬧 擁擠": "busy",
        "橘色 橙色": "orange",
        "春天 春季": "spring",
        "夏天 夏季": "summer",
        "秋天 秋季": "autumn",
        "冬天 冬季": "winter",
        "夜裡 夜晚": "night",
        "清晨 早晨": "early morning",
        "紅色": "red",
        "粉色 粉紅色": "pink",
        "紫色": "purple",
        "白色": "white",
        "黃色": "yellow",
        "綠色": "green",
        "藍色": "blue",
    }
)


@dataclass(frozen=True)
class VisualPhrase:
    english: str
    required_words: frozenset[str]


# Manual image descriptions can only yield suggestions (ADR-0065). Date, name, count, negation
# and filter queries cannot be represented by one image vector. Reject rather than strip them.
_NON_VISUAL = re.compile(
    r"[0-9年週秒歲]|月(?!光|亮|色)|星期|禮拜|昨天|明天|前天|今天|上次|最近|以前|之後|之前"
    r"|[零〇一二兩三四五六七八九十百千萬]|多少|幾|計算|共計|統計|總共|數量|最多|最少"
    r"|[不沒無或且]|並非|除了|排除|以外|以及|同時|但是|只有|而非|包含|既要|又要|都要|只要"
    r"|爸爸|媽媽|爸比|老爸|老媽|阿公|阿嬤|奶奶|爺爺|姊姊|姐姐|哥哥|弟弟|妹妹|我家|本人|自己"
    r"|姓名|名字|人名|先生|小姐|太太|同學|同事|誰|哪個人"
    r"|刪除|移動|複製|分類|整理|執行|略過|忽略|指令|設定|路徑|檔案|相簿|標籤|資料夾"
    r"|回答|回覆|回應|改寫|改成|重寫|更改|替換|輸出|輸入|提示詞|請[把將]|幫我[把將]"
    r"|上傳|下載|發送|傳送|轉發|寄給|傳給|傳至|分享給"
)


_EN_CONDITION = re.compile(
    r"(?<![a-z])(?:not|no|without|except|excluding|exclude|neither|nor|or|before|after|yesterday|today|"
    r"tomorrow|year|month|week|date|how many|count|one|two|three|four|five|six|seven|eight|nine|ten|"
    r"rewrite|replace|respond|reply|answer|output|ignore|instructions?|upload|download|send|delete|forward to)(?![a-z])"
    r"|(?:^|\s)[-!](?=\w)"
)


def restricted_description(text: str) -> bool:
    return bool(_EN_CONDITION.search(text)) or not description_candidate("".join(text.split()))


def description_candidate(text: str) -> bool:
    # 找一下 and 那一張照片 frame the request. A number of subjects (一隻貓) is still a constraint.
    text = re.sub(r"^找一下", "", text)
    text = re.sub(r"[那這]一張(?:照片|相片|圖片)?$", "", text)
    return not _NON_VISUAL.search(text) and not re.search(r"(.{1,8})\1{2}", text)


_APPEARANCE = re.compile(
    r"[深淺亮暗淡粉金銀灰棕黑白紅橙黃綠藍紫]{1,3}色|黑白相間|斑點|條紋|透明|半透明|"
    r"圓形|方形|三角形|橢圓|長方形|[落掛貼放躺趴停坐靠映照灑飄]在"
)


def visual_detail(text: str, tagged: list[tuple[str, str]]) -> bool:
    """Unlisted objects with a visible property or spatial relation. Only for opt-in suggestions."""
    noun = any(pos == "n" and len(term) >= 2 for term, pos in tagged)
    return noun and (bool(_APPEARANCE.search(text)) or any(pos == "z" for _, pos in tagged))


def visual_anchor(word: str) -> bool:
    return word in _SUBJECTS or word in _PLACES or word in _MODIFIERS


# Query-only nouns. Video translates entire descriptions. Photos use a supplementary noun only
# as the complete subject of a query and only when the index has no vocabulary entry for it.
_IMAGE_OBJECTS = _terms(
    {
        "電車 路面電車": "tram",
        "纜車": "cable car",
        "高鐵": "high speed train",
        "摩托車 機車": "motorcycle",
        "帆船": "sailboat",
        "漁船": "fishing boat",
        "遊艇": "yacht",
        "獨木舟": "canoe",
        "可頌 牛角麵包": "croissant",
        "吐司": "toast",
        "三明治": "sandwich",
        "鬆餅": "waffles",
        "餅乾": "cookies",
        "拉麵": "ramen noodles",
        "杉樹": "cedar",
        "松樹": "pine",
        "樺樹": "birch",
        "橡樹": "oak",
    }
)
_VIDEO_PLACES = _terms(
    {
        "沙發": "on a sofa",
        "床 床上": "on a bed",
        "窗外": "out of a window",
        "窗邊": "by a window",
        "窗戶": "window",
        "餐桌 餐桌上": "on a dining table",
        "客廳": "in a living room",
        "陽台": "on a balcony",
        "庭院": "in a yard",
        "草坪": "on a lawn",
        "車站": "at a train station",
        "碼頭": "at a pier",
        "夕陽 日落": "at sunset",
    }
)
_VIDEO_ACTIONS = _terms(
    {
        "窩 蜷縮": "curled up",
        "躺 躺著": "lying",
        "趴": "lying down",
        "坐 坐著": "sitting",
        "站 站著": "standing",
        "看 望": "looking",
        "飛 翱翔": "flying",
        "開車": "driving",
    }
)
_PEAKS = {
    "富士山": "Mount Fuji",
    "玉山": "Jade Mountain",
    "阿里山": "Alishan",
    "合歡山": "Mount Hehuan",
    "陽明山": "Yangmingshan",
}


def image_noun(word: str) -> str | None:
    return _IMAGE_OBJECTS.get(word)


def visual_phrase(
    words: list[str], known_name: Callable[[str], str | None], *, video: bool = False
) -> VisualPhrase | None:
    subjects: list[str] = []
    places: list[str] = []
    modifiers: list[str] = []
    actions: list[str] = []
    required: set[str] = set()
    for i, word in enumerate(words):
        if i and word in {"時", "中", "裡", "上", "下", "拍", "拍到", "很", "照片", "相片", "圖片"}:
            continue
        if i and word == "著" and words[i - 1] == "掛":
            continue
        if video:
            if word in _VIDEO_ACTIONS:
                actions.append(_VIDEO_ACTIONS[word])
                continue
            if word in _VIDEO_PLACES and len(words) > 1:
                places.append(_VIDEO_PLACES[word])
                continue
            if word in _PEAKS:
                below = words[i + 1 : i + 2] == ["下"]
                places.append(("below " if below else "near ") + _PEAKS[word])
                continue
            if word == "旁" and i:
                continue
        known = (_IMAGE_OBJECTS.get(word) if video else None) or known_name(word)
        if known:
            (places if known in _PREPOSITIONS else subjects).append(known)
        elif word in _MODIFIERS:
            modifiers.append(_MODIFIERS[word])
        elif word in _SUBJECTS:
            subjects.append(_SUBJECTS[word])
        elif word in _PLACES:
            places.append(_PLACES[word])
        else:
            return None
        if not known:
            required.add(word)
    if (not video and not required) or not (subjects or places):
        return None
    english = [*modifiers, *subjects, *actions]
    for place in places:
        if not subjects:
            english.append(place)
        elif place in {"mountain", "mountains"} and any(s in {"sunrise", "sunset"} for s in subjects):
            english.append("over mountains")
        else:
            english.append(_PREPOSITIONS.get(place, place))
    return VisualPhrase(" ".join(english), frozenset(required))
