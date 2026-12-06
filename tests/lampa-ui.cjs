/* Integration check against the official web app and the real Mosgaz catalog.
 * Provider video requests receive a locally generated black test clip. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');

const root = path.join(os.tmpdir(), 'umedia-lampa-web');
const clip = path.join(root, 'test-video.mp4');
fs.mkdirSync(root, {recursive: true});
if (!fs.existsSync(clip)) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
    'color=c=black:s=160x90:r=1', '-t', '120', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-y', clip]);
const assets = ['index.html', 'app.min.js', 'css/app.css', 'vender/scrollbar/jquery.scrollbar.css',
    'vender/keypad/style.css', 'webos/webOSTV.js', 'vender/jquery/jquery.js', 'vender/notify/notify.js',
    'vender/scrollbar/jquery.scrollbar.js', 'vender/navigator/navigator.js', 'vender/keypad/keypad.js'];
for (const name of assets) {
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
        await page.route('https://umedia-lampa-test.invalid/**', async route => {
            const name = new URL(route.request().url()).pathname;
            const file = path.join(root, name === '/' ? 'index.html' : name);
            if (fs.existsSync(file) && fs.statSync(file).isFile()) await route.fulfill({path: file,
                contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8'});
            else await route.fulfill({status: 404, body: ''});
        });
        // Exercise the real video lifecycle without downloading any provider media.
        await page.route(/https?:\/\/cdn\d+\.umedia\.click\//, route => route.fulfill({path: clip, contentType: 'video/mp4'}));
        await page.goto('https://umedia-lampa-test.invalid/', {waitUntil: 'domcontentloaded'});
        await page.waitForFunction(() => window.Lampa);
        const language = page.getByText('Русский', {exact: true});
        if (await language.isVisible()) await language.click();
        await page.waitForFunction(() => window.appready);
        await page.waitForSelector('.card');
        await page.waitForFunction(() => Lampa.Activity.active().component === 'main' && !document.querySelector('.activity--load'));
        await page.addScriptTag({path: path.resolve(__dirname, '../umedia.js')});
        console.log('Opened source:', await page.evaluate(() => {
            window.lampa_settings.disable_features.ads = true;
            Lampa.Storage.set('player', 'lampa');
            Lampa.Storage.set('player_timecode', 'continue');
            const card = {id: 90027121, source: 'tmdb', name: 'Мосгаз. Дело №12. Южный порт',
                original_name: 'Мосгаз. Дело №12. Южный порт', first_air_date: '2026-01-01', number_of_seasons: 1};
            for (const n of [1, 2, 3]) Lampa.Timeline.watchedEpisode(card, 1, n, true).handler(95, 2280, 2400);
            Lampa.Activity.push({component: 'umedia_source', title: 'Umedia', url: '', movie: card, page: 1});
            return {active: Lampa.Activity.active().component, registered: !!Lampa.Component.get('umedia_source'), version: window.umedia_plugin.version};
        }));
        await page.waitForFunction(() => $('.umedia-source__title').text().includes('выберите совпадение'));
        await page.locator('.umedia-source__row').first().evaluate(el => $(el).trigger('hover:enter'));
        await page.waitForFunction(() => $('.umedia-source__row').length === 8 && !Lampa.Modal.opened());
        await page.waitForFunction(() => !document.querySelector('.activity--load'));
        assert.equal(await page.evaluate(() => Lampa.Activity.active().component), 'umedia_source');
        assert.match(await page.locator('.umedia-source__filters').innerText(), /1080p/);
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
        assert.deepEqual(errors, []);
        console.log('PASS real Lampa UI and native player: Mosgaz → filters → episode 4 of 8 → next 5 → previous 4 → playlist with 8 episodes → saved resume after closing player');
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
