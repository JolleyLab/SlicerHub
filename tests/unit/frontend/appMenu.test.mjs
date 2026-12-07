import test from 'node:test';
import assert from 'node:assert/strict';
import { getAppMenuItems } from '../../../dev/components/app-menu.js';
import { APP_VIEWS, DEFAULT_APP_VIEW, readAppViewFromUrl } from '../../../dev/components/app-views.js';

const keys = () => getAppMenuItems().map((item) => item.key);

test('the menu is Cases, Workflows and My Groups (no My Projects, My Files or Pending Registrations)', () => {
    assert.deepEqual(keys(), ['cases', 'workflows', 'my-groups']);
});

test('Home is the default view and is reached from the header, not the side menu', () => {
    assert.equal(DEFAULT_APP_VIEW, APP_VIEWS.HOME);
    assert.ok(!keys().includes('home'));
});

test('old My Projects / My Files links read as no view, so they land on Home', () => {
    for (const view of ['projects', 'create-project', 'project-review', 'files']) {
        assert.deepEqual(readAppViewFromUrl(`?view=${view}&projectId=3`), { currentView: null });
    }
    assert.deepEqual(readAppViewFromUrl('?view=cases'), { currentView: APP_VIEWS.CASES });
});
