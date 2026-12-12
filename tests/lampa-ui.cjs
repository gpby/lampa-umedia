/* Integration check against the official web app and the real Mosgaz catalog.
 * Provider video requests receive a locally generated black test clip. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');
const local = process.argv.includes('--local');

const root = path.join(os.tmpdir(), 'umedia-lampa-web');
const clip = path.join(root, 'test-video.mp4');
fs.mkdirSync(root, {recursive: true});
if (!fs.existsSync(clip)) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'color=c=black:s=160x90:r=1', '-t', '120', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-y', clip]);
const assets = ['index.html', 'app.min.js', 'css/app.css', 'vender/scrollbar/jquery.scrollbar.css',
    'vender/keypad/style.css', 'webos/webOSTV.js', 'vender/jquery/jquery.js', 'vender/notify/notify.js',
    'vender/scrollbar/jquery.scrollbar.js', 'vender/navigator/navigator.js', 'vender/keypad/keypad.js'];
for (const name of local ? [] : assets) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        execFileSync('curl', ['-fsSL', '--connect-timeout', '8', '--max-time', '30',
            'https://raw.githubusercontent.com/yumata/lampa/main/' + name, '-o', file]);
    }
}

(async () => {
    const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        headless: true, args: ['--autoplay-policy=no-user-gesture-required']});
    const page = await browser.newPage({viewport: {width: 1600, height: 1000}});
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => {if (/Component.*create error|Activity.*create error/.test(msg.text())) console.error(msg.text());});
    page.on('response', response => {if (response.url().includes('umedia.click/modules/tv/')) console.log('Catalog:', response.status(), response.url());});
    try {
        await page.addInitScript(() => localStorage.setItem('remove_white_and_demo', 'true'));
        if (local) await page.route('**/umedia.js*', route => route.fulfill({path: path.resolve(__dirname, '../umedia.js'), contentType: 'application/javascript'}));
        else await page.route('https://umedia-lampa-test.invalid/**', async route => {
            const name = new URL(route.request().url()).pathname;
            const file = path.join(root, name === '/' ? 'index.html' : name);
            if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({path: file,
                contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8'});
            else await route.fulfill({status: 404, body: ''});
        });
        // Exercise the real video lifecycle without downloading any provider media.
        await page.route(/https?:\/\/cdn\d+\.umedia\.click\//, route => route.fulfill({path: clip, contentType: 'video/mp4'}));
        await page.goto(local ? 'http://127.0.0.1:9118/' : 'https://umedia-lampa-test.invalid/', {waitUntil: 'domcontentloaded'});
        await page.waitForFunction(() => window.Lampa);
        const language = page.getByText('Русский', {exact: true});
        if (await language.isVisible()) await language.click();
        await page.waitForFunction(() => window.appready);
        await page.waitForSelector('.card');
        await page.waitForFunction(() => Lampa.Activity.active().component === 'main' && !document.querySelector('.activity--load'));
        if (local) await page.waitForFunction(() => window.umedia_plugin && umedia_plugin.version === '0.4.1');
        else await page.addScriptTag({path: path.resolve(__dirname, '../umedia.js')});
        console.log('Opened source:', await page.evaluate(() => {
            window.lampa_settings.disable_features.ads = true;
            Lampa.Storage.set('player', 'lampa');
            Lampa.Storage.set('player_timecode', 'continue');
            const card = {id: 90027121, source: 'tmdb', name: 'Мосгаз. Дело №12. Южный порт',
                original_name: 'Мосгаз. Дело №12. Южный порт', first_air_date: '2026-01-01', number_of_seasons: 1,
                img: 'https://umedia.click/images/catalog/27121_img.jpg'};
            for (const n of [1, 2, 3]) Lampa.Timeline.watchedEpisode(card, 1, n, true).handler(95, 2280, 2400);
            Lampa.Activity.push({component: 'umedia_source', title: 'Umedia', url: '', movie: card, page: 1});
            return {active: Lampa.Activity.active().component, registered: !!Lampa.Component.get('umedia_source'), version: window.umedia_plugin.version};
        }));
        await page.waitForFunction(() => $('.umedia-source__row').length === 8 && !Lampa.Modal.opened());
        await page.waitForFunction(() => !document.querySelector('.activity--load'));
        assert.equal(await page.evaluate(() => Lampa.Activity.active().component), 'umedia_source');
        assert.equal(await page.locator('.umedia-source.explorer .explorer__left').count(), 1);
        assert.equal(await page.locator('.umedia-source .filter--search').count(), 1);
        assert.equal(await page.locator('.umedia-source .torrent-item__title').count(), 8);
        assert.equal(await page.locator('.umedia-source .m-general').count(), 8);
        assert.equal(await page.locator('.umedia-source .m-audio').count(), 8);
        assert.equal(await page.evaluate(() => {
            const reference = $('<div class="torrent-item__title">Reference</div>').appendTo('.umedia-source');
            const expected = getComputedStyle(reference[0]).fontSize;
            const actual = getComputedStyle(document.querySelector('.umedia-source__row-title')).fontSize;
            reference.remove();
            return actual === expected;
        }), true);
        await page.locator('.umedia-source .filter--filter').evaluate(el => $(el).trigger('hover:enter'));
        assert.match(await page.locator('.selectbox').innerText(), /Качество[\s\S]*1080p/);
        await page.evaluate(() => {Lampa.Select.close(); Lampa.Controller.toggle('content');});
        assert.equal(await page.locator('.umedia-source__row-title').nth(3).innerText(), 'Серия 4');
        assert.match(await page.locator('.umedia-source__row-title').first().innerText(), /✓/);
        await page.waitForTimeout(600); // Let the native activity/loader transition finish before the screenshot.
        await page.screenshot({path: path.join(os.tmpdir(), 'umedia-source-screen.png')});
        await page.locator('.umedia-source__row').nth(3).evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => Lampa.Player.playdata() && Lampa.Player.playdata().episode === 4);
        await page.waitForFunction(() => document.querySelector('video') && document.querySelector('video').readyState >= 2);
        assert.deepEqual(await page.evaluate(() => [Lampa.PlayerPlaylist.get().length, Lampa.PlayerPlaylist.position(), Lampa.Player.playdata().season]), [8, 3, 1]);
        await page.evaluate(() => Lampa.PlayerPlaylist.next());
        await page.waitForFunction(() => Lampa.Player.playdata().episode === 5);
        await page.evaluate(() => Lampa.PlayerPlaylist.prev());
        await page.waitForFunction(() => Lampa.Player.playdata().episode === 4);
        await page.waitForFunction(() => document.querySelector('video').readyState >= 2 && !document.querySelector('video').paused);
        await page.evaluate(() => Lampa.PlayerPlaylist.show());
        assert.equal(await page.locator('.selectbox .selectbox-item').count(), 8);
        await page.waitForTimeout(600); // Native selectbox slides in from the right.
        await page.screenshot({path: path.join(os.tmpdir(), 'umedia-player-season.png')});
        await page.evaluate(() => Lampa.Select.close());
        await page.waitForFunction(() => Lampa.Player.playdata().timeline.time >= 1);
        await page.evaluate(() => Lampa.Player.close());
        await page.waitForFunction(() => !Lampa.Player.opened() && $('.umedia-source__row-subtitle').eq(3).text().includes('Продолжить'));
        assert.equal(await page.locator('.umedia-source__row').count(), 8);
        console.log('PASS native Explorer + Filter, full season playlist, next/previous and saved resume');

        await page.evaluate(() => {
            Lampa.Activity.backward();
        });
        await page.waitForFunction(() => Lampa.Activity.active().component === 'main' && !document.querySelector('.umedia-source'));
        await page.evaluate(() => {
            Lampa.Activity.push({component: 'umedia_source', title: 'UNET', url: '', page: 1,
                movie: {id: 900899, source: 'tmdb', title: 'Интерстеллар', original_title: 'Interstellar',
                    release_date: '2014-01-01', img: 'https://umedia.click/images/catalog/899_img.jpg'}});
        });
        await page.waitForFunction(() => $('.umedia-source__row').length === 3 && !document.querySelector('.activity--load'));
        assert.match(await page.locator('.umedia-source__row-subtitle').nth(2).innerText(), /SD/);
        assert.match(await page.locator('.umedia-source__row .m-resolution').allTextContents().then(a => a.join(' ')), /3840×2160/);
        assert.doesNotMatch(await page.locator('.umedia-source').innerText(), /720p/);
        await page.waitForTimeout(600);
        await page.screenshot({path: path.join(os.tmpdir(), 'umedia-native-movie.png')});
        await page.locator('.umedia-source__row').nth(1).evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => Lampa.Player.playdata() && Lampa.Player.playdata().quality && document.querySelector('video').readyState >= 2);
        assert.deepEqual(await page.evaluate(() => Object.keys(Lampa.Player.playdata().quality).map(k => k.replace('\u200b', '')).sort()), ['1080p', '2160p', 'SD']);
        assert.match(await page.evaluate(() => decodeURIComponent(Lampa.Player.playdata().url)), /1080p/);
        assert.equal(await page.evaluate(() => Lampa.Player.playdata().translate.tracks.length), 2);
        await page.locator('.player-panel__quality').evaluate(el => $(el).trigger('hover:enter'));
        await page.locator('.selectbox-item').filter({hasText: /2160p/}).evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => decodeURIComponent(Lampa.Player.playdata().url).includes('2160p') && document.querySelector('video').readyState >= 2);
        await page.locator('.player-panel__quality').evaluate(el => $(el).trigger('hover:enter'));
        await page.locator('.selectbox-item').filter({hasText: /1080p/}).evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => decodeURIComponent(Lampa.Player.playdata().url).includes('1080p') && document.querySelector('video').readyState >= 2);
        // Chrome lacks Samsung AVPlay. Exercise the native audio menu with two hardware track handles.
        await page.evaluate(() => {
            window.testAudio = -1;
            const tracks = [0, 1].map(index => {
                const track = {index};
                Object.defineProperty(track, 'enabled', {get: () => testAudio === index, set: value => {if (value) testAudio = index;}});
                return track;
            });
            Lampa.PlayerVideo.listener.send('tracks', {tracks});
        });
        await page.locator('.player-panel__tracks').evaluate(el => $(el).trigger('hover:enter'));
        assert.match(await page.locator('.selectbox').innerText(), /Лицензия/);
        await page.locator('.selectbox-item').filter({hasText: /английский/}).evaluate(el => $(el).trigger('hover:enter'));
        assert.equal(await page.evaluate(() => testAudio), 1);
        await page.evaluate(() => Lampa.Player.close());
        await page.waitForFunction(() => !Lampa.Player.opened());
        await page.locator('.umedia-source .filter--filter').evaluate(el => $(el).trigger('hover:enter'));
        await page.locator('.selectbox-item').filter({has: page.getByText('Качество', {exact: true})}).evaluate(el => $(el).trigger('hover:enter'));
        await page.locator('.selectbox-item').filter({has: page.getByText('1080p', {exact: true})}).evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => $('.umedia-source__row').length === 1 && !Lampa.Select.opened());
        await page.locator('.umedia-source .filter--search').evaluate(el => $(el).trigger('hover:enter'));
        assert.match(await page.locator('.selectbox').innerText(), /Interstellar 2014/);
        await page.evaluate(() => Lampa.Select.close());
        if (local) {
            await page.evaluate(() => Lampa.Activity.backward());
            await page.waitForFunction(() => !document.querySelector('.umedia-source'));
            await page.evaluate(() => Lampa.Activity.push({url: '', component: 'full', id: 247718, method: 'tv', source: 'cub'}));
            await page.waitForSelector('.view--umedia');
            await page.locator('.view--umedia').evaluate(el => $(el).trigger('hover:enter'));
            await page.waitForFunction(() => $('.umedia-source__row').length > 1 && $('.umedia-source .m-general').first().text().includes('S1') && !document.querySelector('.activity--load'));
            assert.doesNotMatch(await page.locator('.umedia-source__title').textContent(), /выберите совпадение/);
            assert(await page.locator('.umedia-source .torrent-item__size').count() > 0);
            await page.waitForTimeout(600);
            await page.screenshot({path: path.join(os.tmpdir(), 'umedia-mobland-ready.png')});
            await page.locator('.umedia-source .filter--filter').evaluate(el => $(el).trigger('hover:enter'));
            await page.locator('.selectbox-item').filter({has: page.getByText('Сезон', {exact: true})}).evaluate(el => $(el).trigger('hover:enter'));
            await page.locator('.selectbox-item').filter({hasText: /Сезон 02/}).evaluate(el => $(el).trigger('hover:enter'));
            await page.waitForFunction(() => $('.umedia-source .m-general').first().text().includes('S2') && !document.querySelector('.activity--load'));
            const count = await page.locator('.umedia-source__row').count();
            await page.locator('.umedia-source__row').nth(1).evaluate(el => $(el).trigger('hover:enter'));
            await page.waitForFunction(() => Lampa.Player.playdata() && Lampa.Player.playdata().season === 2);
            assert.equal(await page.evaluate(() => Lampa.PlayerPlaylist.get().length), count);
            await page.evaluate(() => Lampa.Player.close());
            console.log('PASS actual MobLand card → UNET → ready files in one click, native torrent metadata, season filter and complete season playlist');
            for (const [title, original, year, size] of [
                ['Дюна', 'Dune', '2021', '3840×1606'],
                ['Дюна: Часть вторая', 'Dune: Part Two', '2024', '3840×1600'],
                ['Аватар', 'Avatar', '2009', '3840×2160'],
                ['Аватар: Путь воды', 'Avatar: The Way of Water', '2022', '3840×2160']
            ]) {
                await page.evaluate(() => Lampa.Activity.backward());
                await page.waitForFunction(() => !document.querySelector('.umedia-source'));
                await page.evaluate(({title, original, year}) => Lampa.Activity.push({component: 'umedia_source', title: 'UNET', url: '', page: 1,
                    movie: {id: 900000, title, original_title: original, release_date: year + '-01-01'}}), {title, original, year});
                await page.waitForFunction(size => !document.querySelector('.activity--load') && $('.umedia-source__row').first().find('.m-resolution').text().includes(size), size);
                assert.doesNotMatch(await page.locator('.umedia-source__row .torrent-item__tracker').first().innerText(), /\b\d{3,5}\s*[xх×]\s*\d{3,5}\b/);
                const badge = page.locator('.umedia-source__row').first().locator('.m-resolution').filter({hasText: size});
                assert.notEqual(await badge.evaluate(el => getComputedStyle(el).boxShadow), 'none');
                if (title === 'Дюна: Часть вторая') {
                    await page.waitForTimeout(500);
                    await page.screenshot({path: path.join(os.tmpdir(), 'umedia-film-resolution-badges.png')});
                }
                console.log('PASS live resolution badge:', title, size);
            }
        }
        assert.deepEqual(errors, []);
        console.log('PASS live Interstellar: DVD remains SD, native quality 1080p → 4K → 1080p, audio labels and selection with simulated hardware track handles');
    } catch (err) {
        await page.screenshot({path: path.join(os.tmpdir(), 'umedia-source-ui-failure.png')});
        console.error('UI state:', (await page.locator('body').innerText()).slice(-1800));
        console.error('Page errors:', errors, 'Activity:', await page.evaluate(() => ({active: Lampa.Activity.active().component,
            sourceCount: $('.umedia-source').length, title: $('.umedia-source__title').text(), modal: Lampa.Modal.opened(),
            timeline: Lampa.Player.playdata() && Lampa.Player.playdata().timeline,
            video: [...document.querySelectorAll('video')].map(v => ({current: v.currentTime, duration: v.duration, paused: v.paused, ready: v.readyState}))})));
        throw err;
    } finally { await browser.close(); }
})().catch(err => {console.error(err); process.exitCode = 1;});
