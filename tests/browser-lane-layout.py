"""Lane layout: when a lane opens, the evaluator can grade without scrolling.

Run: python tests/browser-lane-layout.py
Requires Python Playwright and Chromium (or set CHROMIUM_EXECUTABLE).
Reuses the isolated fixture from browser-workflow.py. No request leaves the page.
Screenshots go to /tmp/raps-lane-layout/.
"""

import importlib.util
import json
import os
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = Path('/tmp/raps-lane-layout')
spec = importlib.util.spec_from_file_location('browser_workflow', ROOT / 'tests' / 'browser-workflow.py')
workflow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workflow)

# Phone, small phone, iPad portrait, iPad landscape, laptop.
VIEWPORTS = [(390, 844), (375, 667), (820, 1180), (1180, 820), (1366, 900)]

GEOMETRY = r"""()=>{
  const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return r.height?{top:r.top,bottom:r.bottom,left:r.left,right:r.right}:null;};
  const first=document.querySelector('#items .item:not(.hiddenNt)');
  return {header:box(document.getElementById('evalHeader')),nav:box(document.getElementById('evalPhaseNav')),
    text:box(first?.querySelector('.itemText')),buttons:[...(first?.querySelectorAll('.choice')||[])].map(box),
    timers:['globalTimerCard','quickCufTimerCard'].map(id=>box(document.getElementById(id))),
    mode:box(document.querySelector('.modeSegmented')),review:box(document.getElementById('reviewObservationsBtn')),
    topTabs:box(document.getElementById('tabs')),pageWidth:document.documentElement.scrollWidth,viewport:innerWidth};
}"""


def main():
    checks, errors, external = [], [], []
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get('CHROMIUM_EXECUTABLE', '/usr/bin/chromium'), headless=True)

        def fulfill(route):
            url = urlsplit(route.request.url)
            if url.hostname != '127.0.0.1' or url.port != 8765:
                external.append(route.request.url)
                return route.abort()
            relative = unquote(url.path).lstrip('/') or 'index.html'
            target = (ROOT / relative).resolve()
            if ROOT not in target.parents or not target.is_file():
                return route.fulfill(status=404, body='Not found')
            if relative == 'index.html':
                body = workflow.test_html().encode()
            elif relative == 'app.js':
                source = target.read_text()
                marker = '\nrenderHome();\n})();'
                assert source.count(marker) == 1
                body = source.replace(marker, '\n' + workflow.ADAPTER + marker, 1).encode()
            else:
                body = target.read_bytes()
            route.fulfill(status=200, body=body, content_type='text/html' if relative.endswith('.html')
                          else 'application/javascript' if relative.endswith('.js') else 'text/css')

        for tier in ('1', '3'):
            for width, height in VIEWPORTS:
                context = browser.new_context(service_workers='block', viewport={'width': width, 'height': height}, has_touch=True)
                context.add_init_script(workflow.IDENTITY_FIXTURE)
                context.route('**/*', fulfill)
                page = context.new_page()
                page.set_default_timeout(7000)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto(workflow.ORIGIN + '/', wait_until='networkidle')
                page.locator('#safetyAck').check()
                page.locator('#safetyEnterBtn').click()
                page.evaluate(f"window.__rapsTest.setup('{tier}')")
                page.wait_for_timeout(200)
                g = page.evaluate(GEOMETRY)
                where = f'tier {tier} at {width}x{height}'
                page.screenshot(path=str(ARTIFACTS / f'tier{tier}-{width}x{height}.png'))

                assert g['pageWidth'] <= g['viewport'], (where, 'horizontal scroll', g)
                assert g['text'] and g['text']['top'] >= g['header']['bottom'] - 1, (where, g)
                if height >= 700:
                    assert g['buttons'] and all(b and b['bottom'] <= g['nav']['top'] + 1 for b in g['buttons']), \
                        (where, 'first criterion grade buttons must be on screen when the lane opens', g)
                else:
                    # Short phones (iPhone SE): the first criterion starts on screen.
                    assert g['text']['top'] <= g['nav']['top'] - 20, (where, 'first criterion starts on screen', g)
                assert g['topTabs'] is None, (where, 'the duplicate in-card phase bar is hidden', g)
                assert g['review'] and abs(g['review']['top'] - g['mode']['top']) <= 2, \
                    (where, 'Review observations shares the Observe/Review row', g)
                timers = [t for t in g['timers'] if t]
                if len(timers) == 2:
                    side_by_side = abs(timers[0]['top'] - timers[1]['top']) <= 1
                    assert side_by_side == (560 <= width < 1100), (where, 'timers side by side from 560px; stacked on phones and in the wide left column', g)
                if width >= 1100:
                    # Two columns: timers on the left, checklist on the right, timers stay put while scrolling.
                    assert all(t['right'] <= g['text']['left'] for t in timers), (where, 'timers left of the checklist', g)
                    before = page.locator('#laneSide').bounding_box()['y']
                    page.evaluate('window.scrollBy(0, 900)')
                    page.wait_for_timeout(100)
                    after = page.locator('#laneSide').bounding_box()['y']
                    header_bottom = page.locator('#evalHeader').bounding_box()
                    assert after >= header_bottom['y'] + header_bottom['height'] - 1 and after <= before, (where, before, after)
                    assert page.locator('#globalTimer [data-act="start"]').bounding_box()['y'] < height, (where, 'overall clock stays on screen')
                    page.evaluate('window.scrollTo(0, 0)')
                    page.wait_for_timeout(100)

                # The next criterion is highlighted in place and moves as grading continues.
                items = page.locator('#items .item:not(.hiddenNt)')
                expect(items.nth(0)).to_have_class(__import__('re').compile(r'\bcurrentFocus\b'))
                feedback = page.locator('#observationFeedback')
                if width < 700:
                    assert feedback.bounding_box()['height'] <= 2, (where, 'standing hint is not shown on phones')
                items.nth(0).locator('[data-rating="pass"]').click()
                expect(items.nth(1)).to_have_class(__import__('re').compile(r'\bcurrentFocus\b'))
                assert page.locator('#items .item.currentFocus').count() == 1
                expect(page.locator('#observationFeedbackText')).to_contain_text('saved on device')
                assert feedback.bounding_box()['height'] > 20, (where, 'save message is visible after a change')

                # Glove mode: larger grade controls and wider gaps; remembered after reload.
                glove = page.locator('#gloveModeBtn')
                normal_height = items.nth(2).locator('[data-rating="pass"]').bounding_box()['height']
                page.evaluate('window.scrollTo(0, 0)')  # the header's top row (with the toggles) collapses on scroll
                expect(glove).to_be_visible()
                glove.click()
                expect(glove).to_have_attribute('aria-pressed', 'true')
                row = items.nth(2).locator('.choice')
                boxes = [row.nth(k).bounding_box() for k in range(3)]
                assert all(b['height'] >= 60 for b in boxes) and normal_height < 60, (where, normal_height, boxes)
                gap = min(boxes[k + 1]['x'] - (boxes[k]['x'] + boxes[k]['width']) for k in range(2))
                assert gap >= 14, (where, 'glove gap', gap)
                assert all(page.locator(sel).bounding_box()['height'] >= 56 for sel in
                           ['#globalTimer [data-act="start"]', '#nextUnresolvedBtn', '#observeModeBtn']), where
                assert page.evaluate('document.documentElement.scrollWidth') <= width, (where, 'glove mode horizontal scroll')
                page.screenshot(path=str(ARTIFACTS / f'tier{tier}-{width}x{height}-glove.png'))
                page.reload(wait_until='networkidle')
                if page.locator('#safetyAck').is_visible():  # acknowledgment lasts for the session
                    page.locator('#safetyAck').check()
                    page.locator('#safetyEnterBtn').click()
                page.evaluate("window.__rapsTest.resume()")
                expect(page.locator('#gloveModeBtn')).to_have_attribute('aria-pressed', 'true')
                assert page.locator('#items .item:not(.hiddenNt) [data-rating="pass"]').first.bounding_box()['height'] >= 60
                page.locator('#gloveModeBtn').click()
                expect(page.locator('#gloveModeBtn')).to_have_attribute('aria-pressed', 'false')
                assert page.locator('#items .item:not(.hiddenNt) [data-rating="pass"]').first.bounding_box()['height'] < 60
                context.close()
            checks.append(f'tier {tier}: first criterion and its grade buttons are on screen when the lane opens at '
                          + ', '.join(f'{w}x{h}' for w, h in VIEWPORTS if h >= 700)
                          + '; on 375x667 the first criterion starts on screen')
        checks.append('timers sit side by side from 560px wide and stack on phones; no horizontal scroll')
        checks.append('1100px and wider: timers in a left column that stays on screen while the checklist scrolls')
        checks.append('glove mode: grade buttons 60px+ with 14px+ gaps, other lane controls 56px+, no horizontal scroll, remembered after reload, and turns off cleanly')
        checks.append('the next criterion is highlighted and the highlight follows grading; the save message appears after a change')
        browser.close()

    assert not errors, errors
    assert not external, external
    print(json.dumps({'checks': checks, 'external_requests': len(external), 'page_errors': len(errors),
                      'screenshots': str(ARTIFACTS)}, indent=2))


if __name__ == '__main__':
    main()
