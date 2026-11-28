"""Scenario Applicability: saved profiles, select all, and the class lock.

Run: python tests/browser-scenario-profiles.py
Requires Python Playwright and Chromium (or set CHROMIUM_EXECUTABLE).
Reuses the isolated fixture from browser-workflow.py. No request leaves the page.
Screenshots of the dialog at phone, tablet and laptop widths go to
/tmp/raps-scenario-profiles/.
"""

import importlib.util
import json
import os
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = Path('/tmp/raps-scenario-profiles')
spec = importlib.util.spec_from_file_location('browser_workflow', ROOT / 'tests' / 'browser-workflow.py')
workflow = importlib.util.module_from_spec(spec)
spec.loader.exec_module(workflow)

EXTRA_ADAPTER = r"""
window.__scenarioTest = {
  setup(id='scenario-class') {
    window.__setRapsFixtureRole('enterprise_admin');
    const c={id,name:'Scenario Class',tierId:'1',tierSnapshot:deep(TIERS['1']),status:'draft',scenario:'Range',scenarioVersion:'1',
      scenarioNT:[],homeInstallationId:'TEST',localCreatedByUserId:currentCloudUserId(),students:[],cloudSync:{enabled:false},date:'2026-11-03',roster:'TEST'};
    c.students.push({id:'s1',name:'Learner 1',rank:'A1C',trainingId:'T1',attempts:{}});
    db={schemaVersion:5,deviceId:'scenario-device',classes:[c]};saveDb(c.id);openClass(c.id);
  },
  start() { const c=db.classes[0],s=c.students[0];s.attempts['1']=makeAttempt(c,s,1);saveDb(c.id);openClass(c.id); },
  classNT:()=>deep(db.classes[0].scenarioNT||[]),
  eligible:()=>allItems(TIERS['1']).filter(i=>!i.critical).map(i=>i.id),
  critical:()=>allItems(TIERS['1']).filter(i=>i.critical).map(i=>i.id),
  stored:()=>JSON.parse(localStorage.getItem('RAPS_SCENARIO_PROFILES_V1')||'{}'),
};
"""


def main():
    checks, errors, external, dialogs = [], [], [], []
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get('CHROMIUM_EXECUTABLE', '/usr/bin/chromium'), headless=True)
        context = browser.new_context(service_workers='block', viewport={'width': 820, 'height': 1180})
        context.add_init_script(workflow.IDENTITY_FIXTURE)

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

        context.route('**/*', fulfill)
        page = context.new_page()
        page.set_default_timeout(7000)
        page.on('pageerror', lambda error: errors.append(str(error)))

        def accept(dialog):
            dialogs.append(dialog.message)
            dialog.accept()
        page.on('dialog', accept)

        page.goto(workflow.ORIGIN + '/', wait_until='networkidle')
        page.wait_for_function('!!window.__scenarioTest')
        page.locator('#safetyAck').check()
        page.locator('#safetyEnterBtn').click()
        page.evaluate('window.__scenarioTest.setup()')
        eligible = page.evaluate('window.__scenarioTest.eligible()')
        critical = page.evaluate('window.__scenarioTest.critical()')

        page.locator('#scenarioBtn').click()
        expect(page.locator('#formModalBody')).to_contain_text('Select the noncritical items that don’t apply to your local TTA scenarios.')
        expect(page.locator('#formModalBody')).to_contain_text('The grading profile locks when the first scenario attempt begins')
        expect(page.locator('#formModalBody')).to_contain_text('If a student performs an item marked NT, the evaluator may grade it for that attempt.')
        expect(page.locator('#scenarioPresetSelect')).to_contain_text('No saved profiles yet')
        expect(page.locator('[data-scenario-nt]')).to_have_count(len(eligible))
        for item in critical:
            expect(page.locator(f'[data-scenario-nt="{item}"]')).to_have_count(0)
        checks.append('the dialog shows the new instructions and lists only noncritical items')

        # Select all, then Clear all.
        page.locator('#scenarioSelectAllBtn').click()
        expect(page.locator('#scenarioCount')).to_have_text(f'{len(eligible)} of {len(eligible)} noncritical items marked NT')
        page.locator('#scenarioClearAllBtn').click()
        expect(page.locator('[data-scenario-nt]:checked')).to_have_count(0)
        checks.append('Select all marks every noncritical item and Clear all unmarks them')

        # Save two named profiles.
        lane_a = eligible[:3]
        for item in lane_a:
            page.locator(f'[data-scenario-nt="{item}"]').check()
        page.locator('#scenarioPresetName').fill('Urban night lane')
        page.locator('#saveScenarioPresetBtn').click()
        expect(page.locator('#scenarioPresetStatus')).to_have_text('Saved “Urban night lane” on this device.')
        page.locator('#scenarioClearAllBtn').click()
        page.locator(f'[data-scenario-nt="{eligible[-1]}"]').check()
        page.locator('#scenarioPresetName').fill('Woodland day')
        page.locator('#saveScenarioPresetBtn').click()
        stored = page.evaluate('window.__scenarioTest.stored()')
        assert [p['name'] for p in stored['1']] == ['Urban night lane', 'Woodland day'], stored
        assert stored['1'][0]['ids'] == sorted(lane_a)
        assert page.evaluate('window.__scenarioTest.classNT()') == [], 'Saving a profile does not change the class'
        checks.append('profiles save on this device by name and do not change the class until applied')

        # Saving with an existing name asks, then replaces it.
        page.locator('#scenarioPresetName').fill('woodland DAY')
        page.locator('#saveScenarioPresetBtn').click()
        assert 'Replace the saved profile “Woodland day”?' in dialogs[-1]
        assert [p['name'] for p in page.evaluate('window.__scenarioTest.stored()')['1']] == ['Urban night lane', 'woodland DAY']
        checks.append('saving under an existing name asks before replacing it')

        page.set_viewport_size({'width': 390, 'height': 844})
        page.locator('#formModal .sheet').evaluate('el=>el.scrollTop=0')
        page.locator('#formModal .sheet').screenshot(path=str(ARTIFACTS / 'phone-390.png'))
        page.set_viewport_size({'width': 1366, 'height': 900})
        page.locator('#formModal .sheet').evaluate('el=>el.scrollTop=0')
        page.locator('#formModal .sheet').screenshot(path=str(ARTIFACTS / 'laptop-1366.png'))
        page.set_viewport_size({'width': 820, 'height': 1180})
        page.locator('#formModal .sheet').evaluate('el=>el.scrollTop=0')
        page.locator('#formModal .sheet').screenshot(path=str(ARTIFACTS / 'tablet-820.png'))

        # Load a profile and apply it to the class.
        page.locator('#scenarioPresetSelect').select_option('Urban night lane')
        page.locator('#loadScenarioPresetBtn').click()
        expect(page.locator('[data-scenario-nt]:checked')).to_have_count(3)
        page.locator('#saveScenarioBtn').click()
        assert sorted(page.evaluate('window.__scenarioTest.classNT()')) == sorted(lane_a)
        expect(page.locator('#scenarioCoverage')).to_contain_text(f'{len(eligible) - 3}/{len(eligible)} noncritical active')
        checks.append('loading a profile fills the checklist and Apply to Class saves it to the class')

        # A profile containing an item the curriculum no longer has skips it.
        page.evaluate("""()=>{const v=JSON.parse(localStorage.getItem('RAPS_SCENARIO_PROFILES_V1'));
          v['1'].push({name:'Old curriculum',ids:['ASM-999'],savedAt:1});localStorage.setItem('RAPS_SCENARIO_PROFILES_V1',JSON.stringify(v));}""")
        page.locator('#scenarioBtn').click()
        page.locator('#scenarioPresetSelect').select_option('Old curriculum')
        page.locator('#loadScenarioPresetBtn').click()
        expect(page.locator('#scenarioPresetStatus')).to_contain_text('1 item is no longer in this curriculum')
        expect(page.locator('[data-scenario-nt]:checked')).to_have_count(0)
        page.locator('#deleteScenarioPresetBtn').click()
        assert 'Delete the saved profile “Old curriculum”' in dialogs[-1]
        assert [p['name'] for p in page.evaluate('window.__scenarioTest.stored()')['1']] == ['Urban night lane', 'woodland DAY']
        page.locator('#formModal [data-close]').first.click()
        checks.append('items missing from the curriculum are skipped with a message, and profiles can be deleted')

        # After the first attempt starts, the class profile is locked; profiles still list.
        page.evaluate('window.__scenarioTest.start()')
        page.locator('#scenarioBtn').click()
        expect(page.locator('#formModalTitle')).to_have_text('Scenario Applicability — LOCKED')
        expect(page.locator('#saveScenarioBtn')).to_have_count(0)
        for selector in ['#scenarioSelectAllBtn', '#scenarioClearAllBtn', '#loadScenarioPresetBtn', '#scenarioPresetSelect']:
            expect(page.locator(selector)).to_be_disabled()
        expect(page.locator('#saveScenarioPresetBtn')).to_be_enabled()
        checks.append('a locked class cannot be changed, but its selection can still be saved as a profile')
        browser.close()

    assert not errors, errors
    assert not external, external
    print(json.dumps({'checks': checks, 'external_requests': len(external), 'page_errors': len(errors),
                      'screenshots': str(ARTIFACTS)}, indent=2))


if __name__ == '__main__':
    main()
