import React from 'react';
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import renderer, {act, type ReactTestRenderer} from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Home} from '../App';
import {EmployeeContext} from '../src/context/EmployeeContext';
import {FLAG, clearFlags, setFlags} from '../src/flags/flags';
import {getMyRoles, getSalesPersonOf} from '../api';

// Who sees which page in the sidebar (App.tsx's Home): the CEO Command Centre, Collection Visit Photo and the
// testers' Customer Visit Photo come only from the panel's flags for the signed-in ERP user (src/flags), never
// from a list in this public repository. Salesmen still get Customer Visit Photo from their ERP role. Keeping the
// flags on the phone between starts is tested in feature-flags.test.tsx.

// The sidebar, as the labels it lists (the real one is a drawer; the pages themselves are not rendered).
jest.mock('../src/components/AppShell', () => {
  const {Text} = require('react-native');
  const actual = jest.requireActual('../src/components/AppShell') as object;
  return {
    ...actual,
    AppShell: ({items}: {items: {label: string}[]}) => <Text testID="menu">{items.map(i => i.label).join('|')}</Text>,
  };
});
// Messenger's state, without a signed-in Messenger.
jest.mock('../src/messenger', () => ({
  ...(jest.requireActual('../src/messenger') as object),
  useUnread: () => 0,
  useChatSession: () => ({status: 'signedOut'}),
}));
// ERP: no roles and no Sales Person record unless a test says so.
jest.mock('../api', () => ({
  ...(jest.requireActual('../api') as object),
  getMyRoles: jest.fn(async () => []),
  getSalesPersonOf: jest.fn(async () => null),
}));

const STAFF_ONLY = ['CEO Command Centre', 'Collection Visit Photo', 'Customer Visit Photo'];
const BOSS = 'boss@dm.sa';

let tree: ReactTestRenderer | null = null;

async function sidebarFor(user: string | undefined): Promise<string[]> {
  const value = {
    employeeDetails: {user_id: user, name: 'HR-EMP-00001', employee_name: 'Test Person'},
    setEmployeeDetails: () => {},
  };
  await act(async () => {
    tree = renderer.create(
      <EmployeeContext.Provider value={value}>
        <Home navigation={{navigate: jest.fn()}} />
      </EmployeeContext.Provider>,
    );
  });
  return menu();
}
const menu = (): string[] => String(tree!.root.findByProps({testID: 'menu'}).props.children).split('|');
const staffPages = (labels: string[]) => labels.filter(l => STAFF_ONLY.includes(l));

beforeEach(async () => {
  await clearFlags();
  await AsyncStorage.clear();
  (getMyRoles as jest.Mock<any>).mockImplementation(async () => []);
  (getSalesPersonOf as jest.Mock<any>).mockImplementation(async () => null);
});
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
  });
  tree = null;
});

describe('the sidebar follows the panel flags', () => {
  it('an older panel that sends no flags: no staff-only page, the rest as before', async () => {
    const labels = await sidebarFor(BOSS);
    expect(staffPages(labels)).toEqual([]);
    expect(labels).toEqual(
      expect.arrayContaining(['Attendance', 'Directory', 'Durar Mail', 'Leave', 'Profile', 'Web View']),
    );
  });

  it('shows the pages whose flag is on for the signed-in user, and only those', async () => {
    setFlags(BOSS, {[FLAG.ceoCommandCentre]: true, [FLAG.collectionVisits]: false});
    expect(staffPages(await sidebarFor(BOSS))).toEqual(['CEO Command Centre']);
  });

  it('turns all three on when the panel says so (a tester in the collection team)', async () => {
    setFlags(BOSS, {[FLAG.ceoCommandCentre]: true, [FLAG.collectionVisits]: true, [FLAG.customerVisits]: true});
    expect(staffPages(await sidebarFor(` ${BOSS.toUpperCase()}`)).sort()).toEqual([...STAFF_ONLY].sort());
  });

  it("another employee's flags still saved on a shared phone show nothing", async () => {
    setFlags(BOSS, {[FLAG.ceoCommandCentre]: true, [FLAG.collectionVisits]: true, [FLAG.customerVisits]: true});
    expect(staffPages(await sidebarFor('omar@dm.sa'))).toEqual([]);
    // Nor before ERP has said who is signed in.
    await act(async () => {
      tree?.unmount();
    });
    expect(staffPages(await sidebarFor(undefined))).toEqual([]);
  });

  it('a page appears when the bootstrap brings its flag, and goes when the panel turns it off', async () => {
    expect(staffPages(await sidebarFor(BOSS))).toEqual([]);
    await act(async () => {
      setFlags(BOSS, {[FLAG.collectionVisits]: true});
    });
    expect(staffPages(menu())).toEqual(['Collection Visit Photo']);
    await act(async () => {
      setFlags(BOSS, {[FLAG.collectionVisits]: false});
    });
    expect(staffPages(menu())).toEqual([]);
  });

  it('salesmen see Customer Visit Photo by their ERP role or Sales Person record, with no flag', async () => {
    (getMyRoles as jest.Mock<any>).mockImplementation(async () => ['Salesman']);
    expect(staffPages(await sidebarFor('rep@dm.sa'))).toEqual(['Customer Visit Photo']);
    await act(async () => {
      tree?.unmount();
    });
    (getMyRoles as jest.Mock<any>).mockImplementation(async () => []);
    (getSalesPersonOf as jest.Mock<any>).mockImplementation(async () => ({name: 'Rep'}));
    expect(staffPages(await sidebarFor('rep@dm.sa'))).toEqual(['Customer Visit Photo']);
  });
});
