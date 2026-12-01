import axios from 'axios';
import * as cheerio from 'cheerio';
import { isIP } from 'node:net';
import { savedSession } from '../../settings/credentials.js';

export const CHENGGUODJ_ORIGIN = 'https://chengguodj.com';
const ENTRIES = ['https://cgdj6.com', 'https://chengguo4.com'];
const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    Accept: 'text/html,application/xhtml+xml',
};
const pageOrigins = new WeakMap();
let currentOrigin = CHENGGUODJ_ORIGIN;
let discovery;

export function chengguodjPageOrigin($) {
    return pageOrigins.get($) || CHENGGUODJ_ORIGIN;
}

function readPage(response, origin) {
    const $ = cheerio.load(response.data);
    let data;
    try { data = JSON.parse($('#__NUXT_DATA__').html() || 'null'); } catch { /* validated below */ }
    if (!Array.isArray(data) || !$('title').text().includes('橙果短剧')) {
        throw Object.assign(new Error('橙果短剧返回了无法识别的站点页面'), { code: 'INVALID_SITE_PAGE' });
    }
    pageOrigins.set($, origin);
    return $;
}

async function discoverOrigins() {
    for (const entry of ENTRIES) {
        try {
            const response = await axios.get(entry, {
                headers: HEADERS, timeout: 5000, maxContentLength: 1024 * 1024, maxRedirects: 0,
            });
            const $ = cheerio.load(response.data);
            const origins = new Set();
            $('a[href]').each((_index, node) => {
                const link = $(node);
                if (!/橙果短剧.*线路/.test(link.text())) return;
                try {
                    const url = new URL(link.attr('href'));
                    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
                        url.pathname !== '/' || url.search || url.hash || isIP(url.hostname) ||
                        !url.hostname.includes('.')) return;
                    origins.add(url.origin);
                } catch { /* ignore non-URL links */ }
            });
            if (origins.size) return [...origins].slice(0, 3);
        } catch { /* try the other official entry */ }
    }
    throw Object.assign(new Error('无法读取橙果官方线路，请检查网络后重试'), { statusCode: 502 });
}

async function requestPage(path, origin) {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error('无效的橙果页面路径');
    const session = await savedSession();
    const response = await axios.get(url.href, {
        timeout: 7000, maxContentLength: 4 * 1024 * 1024, maxRedirects: 0,
        headers: {
            ...HEADERS, Referer: `${origin}/`,
            ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
        },
    });
    return readPage(response, origin);
}

export async function fetchChengguodjPage(path) {
    let failure;
    try { return await requestPage(path, currentOrigin); }
    catch (error) {
        if (error.response?.status === 404 && /^\/(?:drama|play)\//.test(path)) {
            throw Object.assign(new Error('橙果原站已更换或移除此剧集，请刷新目录或重新搜索'), { statusCode: 404 });
        }
        if ([400, 401, 404].includes(error.response?.status)) throw error;
        failure = error;
    }

    discovery ??= discoverOrigins().finally(() => { discovery = null; });
    const origins = await discovery;
    for (const origin of origins) {
        if (origin === currentOrigin) continue;
        try {
            // Validate the public site before sending a stored account token to a newly advertised host.
            const home = await axios.get(origin, {
                headers: { ...HEADERS, Referer: `${origin}/` },
                timeout: 5000, maxContentLength: 4 * 1024 * 1024, maxRedirects: 0,
            });
            const $ = readPage(home, origin);
            const page = path === '/' ? $ : await requestPage(path, origin);
            currentOrigin = origin;
            return page;
        } catch (error) { failure = error; }
    }
    throw Object.assign(new Error('橙果短剧当前线路均无法访问，请检查网络后重试'), {
        statusCode: 502, upstreamStatus: failure?.response?.status, networkCode: failure?.code,
    });
}
