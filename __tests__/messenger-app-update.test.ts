import {updateInfo} from '../src/messenger/appUpdate';

describe('app update report', () => {
  it('sends the update id, when it was published, and the runtime', () => {
    expect(
      updateInfo({
        updateId: '0195e1c2-7a1b-7c3d-9e4f-0a1b2c3d4e5f',
        createdAt: new Date('2026-12-03T09:00:00Z'),
        runtimeVersion: '2',
      }),
    ).toEqual({
      updateId: '0195e1c2-7a1b-7c3d-9e4f-0a1b2c3d4e5f',
      updateAt: '2026-12-03T09:00:00.000Z',
      runtime: '2',
    });
  });
  it('sends nothing it does not know (development builds)', () => {
    expect(updateInfo({updateId: null, createdAt: null, runtimeVersion: null})).toEqual({});
    expect(updateInfo({updateId: 'not-a-uuid', createdAt: new Date('x')})).toEqual({});
  });
});
