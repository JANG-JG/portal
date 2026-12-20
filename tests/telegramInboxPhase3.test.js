const assert = require('node:assert/strict');
const test = require('node:test');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-only-dummy-jwt-secret-value';

const { parseVisionJson, buildResultReplyMarkup } = require('../services/telegram/telegramVision.service');
const { isSafePublicHttpUrl, recommendRouteForUrl, buildRouterReplyMarkup } = require('../services/telegram/telegramUrlRouter.service');
const { isValidImageMagicBytes, isTimingSafeEqualStr } = require('../../family-album/routes/internal-telegram.routes');

test('Vision JSON parser handles prescription, bp_monitor, and family_photo safely', () => {
    const rxParsed = parseVisionJson(JSON.stringify({
        docType: 'prescription',
        title: '소아과 처방전',
        prescription: {
            targetLabel: '첫째',
            hospitalName: '우리아이소아과',
            prescriptionDays: 3,
            drugs: [
                { name: '코푸시럽', dosageNote: '식후 30분', timesPerDay: 3 },
                { name: '', dosageNote: '무시됨' }
            ]
        }
    }));
    assert.equal(rxParsed.docType, 'prescription');
    assert.equal(rxParsed.prescription.prescriptionDays, 3);
    assert.equal(rxParsed.prescription.drugs.length, 1);

    const bpParsed = parseVisionJson(JSON.stringify({
        docType: 'bp_monitor',
        title: '혈압 측정',
        bp: { systolic: 122, diastolic: 78, pulse: 68 }
    }));
    assert.equal(bpParsed.docType, 'bp_monitor');
    assert.deepEqual(bpParsed.bp, { systolic: 122, diastolic: 78, pulse: 68 });

    const outRangeBp = parseVisionJson(JSON.stringify({
        docType: 'bp_monitor',
        bp: { systolic: 999, diastolic: 10, pulse: 5 }
    }));
    assert.deepEqual(outRangeBp.bp, { systolic: null, diastolic: null, pulse: null });

    const photoParsed = parseVisionJson(JSON.stringify({
        docType: 'family_photo',
        title: '주말 공원 나들이',
        summary: '아이들이 웃고 있는 사진'
    }));
    const markup = buildResultReplyMarkup('abcd1234', photoParsed, { family_photo: true });
    const callbacks = markup.inline_keyboard.flat().map((b) => b.callback_data);
    assert.ok(callbacks.includes('cb:vision:album_save:abcd1234'));
    assert.ok(callbacks.includes('cb:vision:cancel:abcd1234'));
});

test('Bare URL smart router blocks SSRF private hosts and recommends correct route', () => {
    assert.equal(isSafePublicHttpUrl('https://naver.me/abc123'), true);
    assert.equal(isSafePublicHttpUrl('http://127.0.0.1:3005/api'), false);
    assert.equal(isSafePublicHttpUrl('http://192.168.50.111:3004'), false);
    assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data'), false);
    assert.equal(isSafePublicHttpUrl('http://localhost/admin'), false);
    assert.equal(isSafePublicHttpUrl('file:///etc/passwd'), false);

    assert.equal(recommendRouteForUrl({ url: 'https://naver.me/xyz', title: '식당' }).key, 'outing');
    assert.equal(recommendRouteForUrl({ url: 'https://example.com/post', title: '계룡 아이랑 가볼만한 맛집' }).key, 'outing');
    assert.equal(recommendRouteForUrl({ url: 'https://n.news.naver.com/article/001', title: '오늘의 경제' }).key, 'summary');
    assert.equal(recommendRouteForUrl({ url: 'https://developer.mozilla.org/ko/', title: 'MDN' }).key, 'clip');

    const markup = buildRouterReplyMarkup('deadbeef', 'outing');
    assert.ok(markup.inline_keyboard[0][0].text.includes('추천'));
    assert.equal(markup.inline_keyboard[0][0].callback_data, 'cb:url:outing:deadbeef');
});

test('family-album internal upload validates image magic bytes and timing-safe secrets', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(16)]);
    const fake = Buffer.from('<html>not an image</html>');

    assert.equal(isValidImageMagicBytes(jpeg), true);
    assert.equal(isValidImageMagicBytes(png), true);
    assert.equal(isValidImageMagicBytes(webp), true);
    assert.equal(isValidImageMagicBytes(fake), false);

    assert.equal(isTimingSafeEqualStr('secret123', 'secret123'), true);
    assert.equal(isTimingSafeEqualStr('secret123', 'secret124'), false);
    assert.equal(isTimingSafeEqualStr('', ''), false);
});
