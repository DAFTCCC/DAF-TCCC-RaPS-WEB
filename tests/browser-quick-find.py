"""Quick Find: jump to any criterion by keyword, topic, or ID.

Run: python tests/browser-quick-find.py
Requires Python Playwright and Chromium (or set CHROMIUM_EXECUTABLE).
Reuses the isolated fixture from browser-workflow.py. No request leaves the page.
"""

import importlib.util
import json
import os
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('browser_workflow', ROOT / 'tests' / 'browser-workflow.py')
workflow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workflow)

EXTRA_ADAPTER = r"""
window.__findTest = {
  section:()=>evalState().section,
  sectionOf:id=>itemById(id).section,
  items:()=>allItems(tier()).map(i=>({id:i.id,text:i.text,section:i.section,critical:!!i.critical})),
  markNt(id){const st=evalState();st.ratings[id]='nt';st.methods[id]='scenario-default';st.stamps[id]=now();st.showNt=false;saveDb();renderEval();},
  showNt:()=>!!evalState().showNt,
  obstruction:()=>evaluationStickyMetrics(),
};
"""


def main():
    checks, errors, external = [], [], []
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
                body = source.replace(marker, '\n' + workflow.ADAPTER + EXTRA_ADAPTER + marker, 1).encode()
            else:
                body = target.read_bytes()
            route.fulfill(status=200, body=body, content_type='text/html' if relative.endswith('.html')
                          else 'application/javascript' if relative.endswith('.js') else 'text/css')

        for width, height in [(390, 844), (820, 1180), (1366, 900)]:
            context = browser.new_context(service_workers='block', viewport={'width': width, 'height': height})
            context.add_init_script(workflow.IDENTITY_FIXTURE)
            context.route('**/*', fulfill)
            page = context.new_page()
            page.set_default_timeout(7000)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(workflow.ORIGIN + '/', wait_until='networkidle')
            page.locator('#safetyAck').check()
            page.locator('#safetyEnterBtn').click()
            page.evaluate("window.__rapsTest.setup('3')")
            items = page.evaluate('window.__findTest.items()')
            where = f'{width}x{height}'

            # Keyword search across every phase.
            page.locator('#quickFindBtn').click()
            expect(page.locator('#formModalTitle')).to_have_text('Find a criterion')
            expect(page.locator('#quickFindInput')).to_be_focused()
            page.locator('#quickFindInput').fill('tourniquet')
            expected = [i['id'] for i in items if 'tourniquet' in (i['id'] + ' ' + i['text']).lower()]
            expect(page.locator('[data-find-item]')).to_have_count(min(len(expected), 40))
            assert len({i['section'] for i in items if i['id'] in expected}) > 1, 'matches come from several phases'
            # Pick a match in a different phase from the one on screen.
            current = page.evaluate('window.__findTest.section()')
            target = next(i for i in expected if page.evaluate('id=>window.__findTest.sectionOf(id)', i) != current)
            page.locator(f'[data-find-item="{target}"]').click()
            expect(page.locator('#formModal')).not_to_have_class(re.compile(r'\bopen\b'))
            assert page.evaluate('window.__findTest.section()') == page.evaluate('id=>window.__findTest.sectionOf(id)', target)
            article = page.locator(f'[data-article="{target}"]')
            box, obstruction = article.bounding_box(), page.evaluate('window.__findTest.obstruction()')
            nav_top = page.locator('#evalPhaseNav').bounding_box()['y']
            assert box['y'] >= obstruction['unobstructedTop'] - 2 and box['y'] < nav_top, (where, box, obstruction)
            expect(article).to_have_class(re.compile(r'\bfindFlash\b'))
            expect(article.locator('[data-rating="pass"]')).to_be_focused()
            checks_key = f'{where}: keyword search jumps to the criterion in its phase, below the header, with focus on PASS'

            # Topic chip, then Enter takes the first match.
            page.locator('#quickFindBtn').click()
            page.locator('[data-find-topic="Airway"]').click()
            expect(page.locator('[data-find-topic="Airway"]')).to_have_attribute('aria-pressed', 'true')
            first = page.locator('[data-find-item]').first.get_attribute('data-find-item')
            assert re.search(r'airway|npa|cric|recovery position|suction', next(i['text'] for i in items if i['id'] == first), re.I)
            page.locator('#quickFindInput').press('Enter')
            expect(page.locator(f'[data-article="{first}"] [data-rating="pass"]')).to_be_focused()

            # An ID works, and "/" opens Find from the keyboard.
            page.locator('body').click(position={'x': 2, 'y': 2})
            page.keyboard.press('/')
            expect(page.locator('#quickFindInput')).to_be_focused()
            page.locator('#quickFindInput').fill(items[-1]['id'].lower())
            expect(page.locator('[data-find-item]')).to_have_count(1)
            page.locator('#formModal [data-close]').first.click()

            # A noncritical item hidden as NT is revealed when found.
            nt = next(i for i in items if not i['critical'])
            page.evaluate('id=>window.__findTest.markNt(id)', nt['id'])
            expect(page.locator(f'[data-article="{nt["id"]}"]')).to_be_hidden()
            page.locator('#quickFindBtn').click()
            page.locator('#quickFindInput').fill(nt['id'])
            expect(page.locator(f'[data-find-item="{nt["id"]}"]')).to_contain_text('NT')
            page.locator(f'[data-find-item="{nt["id"]}"]').click()
            assert page.evaluate('window.__findTest.showNt()')
            expect(page.locator(f'[data-article="{nt["id"]}"]')).to_be_visible()

            # Typing "/" inside a note does not open Find.
            page.locator('#reviewModeBtn').click()
            note = page.locator('textarea.note').first
            note.click()
            note.type('a/b')
            expect(page.locator('#formModal')).not_to_have_class(re.compile(r'\bopen\b'))
            context.close()
            checks.append(checks_key)
        checks.append('topics filter matches; Enter jumps to the first; IDs match exactly; / opens Find except while typing')
        checks.append('a criterion hidden as NT is revealed when found')
        browser.close()

    assert not errors, errors
    assert not external, external
    print(json.dumps({'checks': checks, 'external_requests': len(external), 'page_errors': len(errors)}, indent=2))


if __name__ == '__main__':
    main()
