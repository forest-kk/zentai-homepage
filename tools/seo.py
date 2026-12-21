"""検索エンジンとAI（ChatGPT・Gemini・Claude など）向けの情報を、公開用のHTMLに自動で足す。

tools/build_pages.py が公開のたびに呼ぶ。元のHTMLは変えないので、ページを直す人は何もしなくてよい
（題名 <title> と説明文 <meta name="description"> だけは、ページごとに人が書く）。

足すもの:
  - 正式な住所（canonical）、日本語版と英語版の対応（hreflang）、共有されたときの表示（og: / twitter:）
  - 会社・店舗・ホテル・事業・お知らせ・パンくず・よくある質問の構造化データ（JSON-LD）
  - 動きで数えあげる数字（data-count）の最終の値。画面を動かさずに読む相手に「0」と読まれないようにする
  - サイト内のリンクを .html の無い正式な住所にそろえる
  - sitemap.xml

会社の基本情報（住所・電話・従業員数など）が変わったら、このファイルの ORG なども直す。
構造化データに書いてよいのは、ページに載っている事実だけ。
"""
import html
import json
import re
from urllib.parse import urljoin

SITE = 'https://www.forest-kk.co.jp'
ORG_ID = SITE + '/#org'


def address(code, region, city, street):
    return {'@type': 'PostalAddress', 'postalCode': code, 'addressRegion': region, 'addressLocality': city,
            'streetAddress': street, 'addressCountry': 'JP'}


ORG = {
    '@type': 'Organization', '@id': ORG_ID,
    'name': '株式会社フォレスト', 'alternateName': 'FOREST Co., Ltd.',
    'url': SITE + '/', 'logo': SITE + '/media/logo.png', 'image': SITE + '/media/hero-poster.jpg',
    'description': '熊本県山鹿市に本社を置く、1950年創業の会社。木材（木製パレット・木箱）、物流・包装、運送、織布、タイヤ販売、ホテル、不動産、太陽光発電の8つの事業を行う。',
    'foundingDate': '1950-08',
    'numberOfEmployees': {'@type': 'QuantitativeValue', 'value': 66},
    'telephone': '+81-968-32-3101', 'faxNumber': '+81-968-32-3106', 'email': 'info@forest-kk.co.jp',
    'address': address('861-0603', '熊本県', '山鹿市', '鹿北町岩野15'),
    'sameAs': ['https://youtube.com/@forest_kumamoto_ymg', 'https://www.instagram.com/1950.8.16_forest',
               'https://www.tiktok.com/@forest_kumamoto_ymg'],
    'subOrganization': {'@type': 'Organization', 'name': '株式会社カリク'},
}
ORG_EN = {
    **ORG, 'name': 'FOREST Co., Ltd.', 'alternateName': '株式会社フォレスト',
    'description': 'A company founded in 1950 and headquartered in Yamaga City, Kumamoto Prefecture, Japan. Its eight businesses are lumber (wooden pallets and crates), logistics and packaging, transport, weaving, tire sales, hotels, real estate, and solar power.',
    'address': address('861-0603', 'Kumamoto', 'Yamaga-shi', '15 Kahokumachi Iwano'),
    'subOrganization': {'@type': 'Organization', 'name': 'Kariku Co., Ltd.'},
}

# 事業部のページ：提供しているもの（日本語, 英語）
SERVICES = {
    'wood.html': (['木製パレットの製造', '木箱の設計・製造', '梱包材の製造', '梱包作業請負'],
                  ['Wooden pallet manufacturing', 'Wooden crate design and manufacturing', 'Packaging material manufacturing', 'Contract packing']),
    'logistics.html': (['パレット・包装資材の販売', '営業倉庫での保管', '梱包・入出庫・在庫管理'],
                       ['Sales of pallets and packaging materials', 'Commercial warehousing', 'Packing, inbound/outbound handling and inventory control']),
    'transport.html': (['九州・中国地方への配送'], ['Delivery across the Kyushu and Chugoku regions of Japan']),
    'weaving.html': (['工業用織布の製造'], ['Industrial woven fabric manufacturing']),
    'tire.html': (['タイヤ販売', 'タイヤ・ホイール・バッテリーなどの交換・取付', '4輪アライメント測定'],
                  ['Tire sales', 'Tire, wheel and battery replacement and installation', 'Four-wheel alignment measurement']),
    'hotel.html': (['ホテルの運営'], ['Hotel operation']),
    'realestate.html': (['オフィスビルの賃貸', '倉庫の賃貸'], ['Office leasing', 'Warehouse leasing']),
    'solar.html': (['太陽光発電・売電'], ['Solar power generation and electricity sales']),
}
# 店舗・ホテル（所在地のある施設）
PLACES = {
    'tire.html': (
        {'@type': 'TireShop', '@id': SITE + '/tire#shop', 'name': 'タイヤパークフォレスト', 'telephone': '+81-968-44-8880',
         'address': address('861-0552', '熊本県', '山鹿市', '杉948-1'), 'image': SITE + '/media/tire/hero.webp'},
        {'name': 'Tire Park FOREST', 'address': address('861-0552', 'Kumamoto', 'Yamaga-shi', '948-1 Sugi')}),
    'hotel.html': (
        {'@type': 'Hotel', '@id': SITE + '/hotel#hotel', 'name': 'スーパーホテル熊本・山鹿', 'telephone': '+81-968-43-9000',
         'address': address('861-0517', '熊本県', '山鹿市', '大橋通902-2'), 'numberOfRooms': 101,
         'url': 'https://www.superhotel.co.jp/s_hotels/yamaga/', 'image': SITE + '/media/hotel/hero.webp'},
        {'name': 'Super Hotel Kumamoto Yamaga', 'address': address('861-0517', 'Kumamoto', 'Yamaga-shi', '902-2 Ohashidori')}),
}
PAGE_TYPE = {'company.html': 'AboutPage', 'contact.html': 'ContactPage', 'news.html': 'CollectionPage', 'faq.html': 'FAQPage'}


def page_url(path):
    """公開後の住所。Cloudflare Pages では .html が付かない"""
    if path.endswith('index.html'):
        path = path[:-len('index.html')]
    return f'{SITE}/{path[:-5] if path.endswith(".html") else path}'


def pair(path, files):
    """日本語版と英語版の両方があるページなら (日本語のパス, 英語のパス)"""
    ja = path[3:] if path.startswith('en/') else path
    return (ja, 'en/' + ja) if ja in files and 'en/' + ja in files else None


def text_of(fragment):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', fragment))).strip()


def meta(s, attr, name):
    m = re.search(rf'<meta {attr}="{re.escape(name)}" content="([^"]*)"', s)
    return html.unescape(m.group(1)) if m else ''


def breadcrumb(path, s, title):
    base = page_url(path)
    en = path.startswith('en/')
    items = [('HOME', page_url('en/index.html' if en else 'index.html'))]
    m = re.search(r'<p class="wd-breadcrumb"[^>]*>(.*?)</p>', s, re.S)
    if m:
        for href, label in re.findall(r'<a href="([^"]+)"[^>]*>(.*?)</a>', m.group(1), re.S)[1:]:
            target = urljoin(f'{SITE}/{path}', href)
            target = re.sub(r'index\.html', '', target)
            items.append((text_of(label), re.sub(r'\.html(?=#|$)', '', target)))
    items.append((title, base))
    return {'@type': 'BreadcrumbList', 'itemListElement': [
        {'@type': 'ListItem', 'position': i, 'name': n, 'item': u} for i, (n, u) in enumerate(items, 1)]}


def faq(s):
    out = []
    for q, a in re.findall(r'<details[^>]*>\s*<summary>(.*?)</summary>\s*<div>(.*?)</div>\s*</details>', s, re.S):
        out.append({'@type': 'Question', 'name': text_of(q), 'acceptedAnswer': {'@type': 'Answer', 'text': text_of(a)}})
    return out


def structured_data(path, s, news):
    en = path.startswith('en/')
    name = path[3:] if en else path
    lang = 'en' if en else 'ja'
    url, desc = page_url(path), meta(s, 'name', 'description')
    title = meta(s, 'property', 'og:title').split(' | ')[0]
    image = urljoin(f'{SITE}/{path}', meta(s, 'property', 'og:image'))
    org = ORG_EN if en else ORG
    site_id = SITE + '/#website'
    page = {'@type': PAGE_TYPE.get(name, 'WebPage'), '@id': url + '#page', 'url': url, 'name': title, 'description': desc,
            'inLanguage': lang, 'isPartOf': {'@id': site_id}, 'publisher': {'@id': ORG_ID}, 'primaryImageOfPage': image}
    graph = [org, {'@type': 'WebSite', '@id': site_id, 'url': SITE + '/', 'name': ORG['name'], 'alternateName': ORG['alternateName'],
                   'inLanguage': ['ja', 'en'], 'publisher': {'@id': ORG_ID}}, page]
    if name == 'index.html':
        page['about'] = {'@id': ORG_ID}
    else:
        page['breadcrumb'] = breadcrumb(path, s, title)
    if name in SERVICES:
        graph.append({'@type': 'Service', '@id': url + '#service', 'name': title, 'description': desc, 'url': url,
                      'serviceType': SERVICES[name][1 if en else 0], 'provider': {'@id': ORG_ID}})
    if name in PLACES:
        ja_place, en_diff = PLACES[name]
        graph.append({'url': url, **ja_place, **(en_diff if en else {}), 'parentOrganization': {'@id': ORG_ID}})
    if name == 'faq.html':
        page['mainEntity'] = faq(s)
        if not page['mainEntity']:
            raise SystemExit(f'{path} から質問と答えを読み取れません')
    m = re.fullmatch(r'news-(\d+)\.html', name)
    if m and int(m.group(1)) in news:
        o = news[int(m.group(1))]
        graph.append({'@type': 'NewsArticle', '@id': url + '#article', 'headline': o['title'], 'description': o['excerpt'],
                      'datePublished': o['date'], 'inLanguage': 'ja', 'mainEntityOfPage': {'@id': url + '#page'},
                      'image': [f"{SITE}/{im['src']}" for im in o['images']] or [image],
                      'author': {'@id': ORG_ID}, 'publisher': {'@id': ORG_ID}})
    return {'@context': 'https://schema.org', '@graph': graph}


def clean_links(path, s, files):
    """サイト内のリンクを公開後の住所（.html なし）にそろえる。転送を1回はさまずに済む"""
    def fix(m):
        name, tail = m.group(2), m.group(3) or ''
        target = urljoin('/' + path, name).lstrip('/')
        if target not in files:
            raise SystemExit(f'{path} のリンク先がありません：{name}')
        short = re.sub(r'(^|/)index\.html$', r'\1', name)
        short = short[:-5] if short.endswith('.html') else short or './'
        return f'{m.group(1)}{short}{tail}"'
    return re.sub(r'(<a\b[^>]*?\bhref=")((?!https?:|//)[^"#?]+\.html)([#?][^"]*)?"', fix, s)


def enrich(path, s, files, news):
    """公開用のHTMLに、検索・AI向けの情報を足して返す"""
    s = re.sub(r'(<(\w+)[^>]*\bdata-count="(\d+)"[^>]*>)0(?=</\2>)', r'\1\3', s)
    s = clean_links(path, s, files)
    if path == '404.html':
        return s
    for tag in ('<title>', 'name="description"', 'property="og:title"', 'property="og:image"'):
        if tag not in s:
            raise SystemExit(f'{path} に {tag} がありません。ほかのページにならって足してください')
    e = lambda t: html.escape(t, quote=True)
    en, url = path.startswith('en/'), page_url(path)
    image = urljoin(f'{SITE}/{path}', meta(s, 'property', 'og:image'))
    s = re.sub(r'(<meta property="og:image" content=")[^"]*"', lambda m: f'{m.group(1)}{e(image)}"', s, count=1)
    tags = [f'<link rel="canonical" href="{url}">']
    p = pair(path, files)
    if p:
        tags += [f'<link rel="alternate" hreflang="ja" href="{page_url(p[0])}">',
                 f'<link rel="alternate" hreflang="en" href="{page_url(p[1])}">',
                 f'<link rel="alternate" hreflang="x-default" href="{page_url(p[0])}">']
    tags += [f'<meta property="og:url" content="{url}">',
             f'<meta property="og:type" content="{"article" if re.match(r"news-[0-9]", path) else "website"}">',
             f'<meta property="og:site_name" content="{e((ORG_EN if en else ORG)["name"])}">',
             f'<meta property="og:locale" content="{"en_US" if en else "ja_JP"}">',
             '<meta name="twitter:card" content="summary_large_image">']
    if 'application/ld+json' not in s:  # 専用の構造化データを持つページ（ピタフォーム）はそのまま使う
        data = json.dumps(structured_data(path, s, news), ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
        tags.append(f'<script type="application/ld+json">{data}</script>')
    return s.replace('</head>', '\n'.join(tags) + '\n</head>', 1)


def sitemap(files, news):
    rows = []
    for p in sorted(f for f in files if f.endswith('.html') and f != '404.html'):
        extra = ''
        m = re.fullmatch(r'news-(\d+)\.html', p)
        if m and int(m.group(1)) in news:
            extra += f"<lastmod>{news[int(m.group(1))]['date']}</lastmod>"
        both = pair(p, files)
        if both:
            extra += ''.join(f'<xhtml:link rel="alternate" hreflang="{l}" href="{page_url(x)}"/>' for l, x in zip(('ja', 'en'), both))
        rows.append(f'  <url><loc>{page_url(p)}</loc>{extra}</url>\n')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" '
            'xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' + ''.join(rows) + '</urlset>\n')
