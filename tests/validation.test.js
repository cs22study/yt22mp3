'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseYouTubeUrl,
  sanitizeFilename,
  toTraditionalChinese,
  buildCategorizedFilename,
  formatTaipeiDateTime,
  escapeHtml,
  sanitizeCsvCell,
  validateConversionOptions,
  classifyLicense
} = require('../shared/validation');

test('parseYouTubeUrl accepts official YouTube formats and extracts 11-char ID', () => {
  const cases = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s', 'dQw4w9WgXcQ'],
    ['https://youtu.be/BaW_jenozKc', 'BaW_jenozKc'],
    ['https://m.youtube.com/shorts/aqz-KE-bpKQ', 'aqz-KE-bpKQ'],
    ['https://music.youtube.com/watch?v=9bZkp7q19f0', '9bZkp7q19f0'],
    ['https://www.youtube.com/live/jfKfPfyJRdk', 'jfKfPfyJRdk']
  ];
  for (const [input, expectedId] of cases) {
    const res = parseYouTubeUrl(input);
    assert.equal(res.valid, true, `Expected valid for ${input}`);
    assert.equal(res.videoId, expectedId);
    assert.equal(res.canonicalUrl, `https://www.youtube.com/watch?v=${expectedId}`);
  }
});

test('parseYouTubeUrl rejects unsafe protocols, non-YouTube domains, and injection payloads', () => {
  const badInputs = [
    '',
    'javascript:alert(1)',
    'file:///C:/Windows/System32',
    'https://evil.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=bad_id',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ;rm -rf /',
    null
  ];
  for (const input of badInputs) {
    const res = parseYouTubeUrl(input);
    assert.equal(res.valid, false, `Expected invalid for ${String(input)}`);
  }
});

test('sanitizeFilename preserves CJK & English original title while preventing traversal/reserved names', () => {
  assert.equal(
    sanitizeFilename('台灣風景 4K 縮時攝影：台北101 / 淡水夕陽?', 'dQw4w9WgXcQ'),
    '台灣風景 4K 縮時攝影：台北101 _ 淡水夕陽_'
  );
  assert.equal(sanitizeFilename('..\\..\\evil<script>.mp4', 'dQw4w9WgXcQ'), '_._evil_script_.mp4');
  assert.equal(sanitizeFilename('CON', 'dQw4w9WgXcQ'), '_CON');
  assert.equal(sanitizeFilename('aux.txt', 'dQw4w9WgXcQ'), '_aux.txt');
  assert.equal(sanitizeFilename('   ...   ', 'dQw4w9WgXcQ'), 'youtube_dQw4w9WgXcQ');
  assert.equal(sanitizeFilename('A'.repeat(200), 'dQw4w9WgXcQ').length, 140);
});

test('escapeHtml neutralizes XSS vectors', () => {
  const payload = `<img src=x onerror="alert('xss')"> & 'test'`;
  const escaped = escapeHtml(payload);
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt; &amp; &#39;test&#39;');
});

test('sanitizeCsvCell prevents spreadsheet formula injection', () => {
  assert.equal(sanitizeCsvCell('=CMD|"/C calc"!A0'), `"'=CMD|""/C calc""!A0"`);
  assert.equal(sanitizeCsvCell('+1+1'), `"'+1+1"`);
  assert.equal(sanitizeCsvCell('-2+3'), `"'-2+3"`);
  assert.equal(sanitizeCsvCell('@SUM(1,1)'), `"'@SUM(1,1)"`);
  assert.equal(sanitizeCsvCell('一般影片名稱'), '"一般影片名稱"');
});

test('validateConversionOptions enforces format and quality allowlists', () => {
  assert.deepEqual(validateConversionOptions('mp4', '1080'), {
    valid: true, format: 'mp4', quality: '1080', error: ''
  });
  assert.deepEqual(validateConversionOptions('MP3', ''), {
    valid: true, format: 'mp3', quality: '192', error: ''
  });
  assert.equal(validateConversionOptions('exe', '720').valid, false);
  assert.equal(validateConversionOptions('mp3', '999;whoami').valid, false);
});

test('classifyLicense distinguishes Creative Commons from standard license', () => {
  assert.equal(classifyLicense('creativeCommon').isCreativeCommons, true);
  assert.equal(classifyLicense('Creative Commons Attribution license (reuse allowed)').isCreativeCommons, true);
  assert.equal(classifyLicense('youtube').isCreativeCommons, false);
  assert.equal(classifyLicense('').code, 'unknown');
});

test('buildCategorizedFilename prepends category tag without double prefixing', () => {
  assert.equal(
    buildCategorizedFilename('必聽新歌 / 華語排行', '國語流行', 'dQw4w9WgXcQ'),
    '[國語流行] 必聽新歌 _ 華語排行'
  );
  assert.equal(
    buildCategorizedFilename('[國語流行] 必聽新歌', '國語流行', 'dQw4w9WgXcQ'),
    '[國語流行] 必聽新歌'
  );
  assert.equal(
    buildCategorizedFilename('純原片名', '無分類', 'dQw4w9WgXcQ'),
    '純原片名'
  );
});

test('formatTaipeiDateTime converts UTC ISO strings to Asia/Taipei (UTC+8)', () => {
  assert.equal(formatTaipeiDateTime('2026-12-03T05:58:05.000Z'), '2026-12-03 13:58:05');
  assert.equal(formatTaipeiDateTime('2026-12-03T20:10:00.000Z'), '2026-12-04 04:10:00');
});

test('parseYouTubeUrl strips &list= playlist params and rejects bare playlist URLs', () => {
  const withList = parseYouTubeUrl('https://www.youtube.com/watch?v=YovF-DzZlw0&list=PLhU6qTo5tQeXVBd-5yxOEWO5xC-Mt7ji5&index=2');
  assert.equal(withList.valid, true);
  assert.equal(withList.videoId, 'YovF-DzZlw0');
  assert.equal(withList.canonicalUrl, 'https://www.youtube.com/watch?v=YovF-DzZlw0');
  assert.equal(withList.hadPlaylistParam, true);

  const barePlaylist = parseYouTubeUrl('https://www.youtube.com/playlist?list=PLhU6qTo5tQeXVBd-5yxOEWO5xC-Mt7ji5');
  assert.equal(barePlaylist.valid, false);
  assert.equal(barePlaylist.hadPlaylistParam, true);
});

test('toTraditionalChinese converts Simplified Chinese titles & music phrases accurately', () => {
  const input = '【2026抖音热歌】2026 十一月 热门歌曲爆火 💖 社交媒体刷屏神曲 🎧 那些直击人心的歌 🎶 杨天一 - 没能成为你的白马，承桓 - 座位，次次陷落，爱错 - 胡睿 | 周杰倫';
  const converted = toTraditionalChinese(input);
  assert.equal(
    converted,
    '【2026抖音熱歌】2026 十一月 熱門歌曲爆火 💖 社交媒體刷屏神曲 🎧 那些直擊人心的歌 🎶 楊天一 - 沒能成為你的白馬，承桓 - 座位，次次陷落，愛錯 - 胡睿 | 周杰倫'
  );
  assert.equal(
    buildCategorizedFilename('周榜热门音乐合集', '国语流行', 'dQw4w9WgXcQ'),
    '[國語流行] 週榜熱門音樂合集'
  );
});
