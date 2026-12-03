/**
 * Зубы показа папки сессии в библиотеке (recording-sessions c1, M4 К7). Предмет — таблица проб
 * кабинета (поведение, jsdom) и проводка обоих близнецов к правилу ядра (статический предикат,
 * как у `sample-library-layout.test.ts`).
 * Порчи → красный: у папки пропал орган выноса либо появилось «Удалить»; дом рисует подпись
 * своей строкой, а не зовёт ядро; системный набор попал в цели переноса; хук кабинета снова
 * судит вынос правилом «только для чтения».
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { Collection, MediaSample } from '@membrana/media-library-service';

import { CabinetSampleTable, type CabinetSampleTableProps } from './CabinetSampleTable';

afterEach(cleanup);

const REPO = join(__dirname, '..', '..', '..', '..', '..');
const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');

const PANEL = read('apps/cabinet/src/components/sample-library/SampleLibraryMainPanel.tsx');
const SIDEBAR = read('apps/cabinet/src/components/sample-library/SampleLibrarySidebar.tsx');
const HOOK = read('apps/cabinet/src/lib/useCabinetSampleLibrary.ts');
const STUDIO = read('apps/client/src/modules/SampleLibraryModule.tsx');

const SAMPLE = { id: 's1', title: 'проба-1', class: 'unlabeled', label: 'unlabeled', source: 'mic-recording', sizeBytes: 10 } as unknown as MediaSample;
const TARGET = { id: 'c-user', name: 'Мой набор', kind: 'user' } as Collection;

function renderTable(overrides: Partial<CabinetSampleTableProps>): void {
  render(
    <CabinetSampleTable
      rows={[SAMPLE]}
      playback={{ selectedSampleId: null, status: 'idle' } as CabinetSampleTableProps['playback']}
      playbackDisabled={false}
      onSelectRow={() => {}}
      onTogglePlay={() => {}}
      mode="node"
      showMove
      moveTargets={[TARGET]}
      onMove={() => {}}
      onRemove={() => {}}
      {...overrides}
    />,
  );
}

describe('папка сессии в таблице проб кабинета', () => {
  it('пробы папки выносятся в набор человека, удаления у них нет', () => {
    renderTable({ readOnly: true, canMutate: true });
    expect(screen.getByRole('option', { name: 'Мой набор' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Удалить' })).toBeNull();
  });

  it('тарифный набор: ни выноса, ни удаления; свой набор: оба органа', () => {
    renderTable({ readOnly: true, canMutate: false });
    expect(screen.queryByRole('option', { name: 'Мой набор' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить' })).toBeNull();
    cleanup();
    renderTable({ readOnly: false, canMutate: true });
    expect(screen.getByRole('option', { name: 'Мой набор' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Удалить' })).toBeTruthy();
  });
});

describe('оба дома зовут правило ядра', () => {
  it('подпись системного набора — из ядра, а не своей строкой у выбранного набора', () => {
    for (const src of [PANEL, STUDIO]) {
      expect(src).toContain('systemCollectionBadge(');
      expect(src).not.toMatch(/kind === 'system' \? \(\s*<span[^>]*>системный датасет/u);
    }
  });

  it('критерий словами — только у папки сессии: заголовок и список наборов судит ядро по набору, а не по имени', () => {
    // Помощник имени (`sessionFolderDisplayName`) судит одну строку и набора не видит: позови
    // его дом напрямую — набор человека «Сессия №… · drone-likeness» показался бы переведённым.
    expect(PANEL).toContain('collectionDisplayName(selectedCollection, CHART_LIST_CRITERIA)');
    expect(SIDEBAR).toContain('{collectionDisplayName(col, CHART_LIST_CRITERIA)}');
    for (const src of [PANEL, SIDEBAR]) expect(src).not.toContain('sessionFolderDisplayName');
  });

  it('вынос судит `canMoveSamplesOut`; орган выноса кабинета получает именно его', () => {
    expect(HOOK).toMatch(/const canMoveOut = [^;]*canMoveSamplesOut\(selectedCollection\);/u);
    expect(HOOK).toContain('if (!toId || !canMoveOut) return;');
    expect(PANEL).toContain('canMutate={canMoveOut}');
    expect(STUDIO).toContain('const canMoveFrom = canMoveSamplesOut(selected);');
  });

  it('системный набор (и папка сессии) не предлагается ЦЕЛЬЮ переноса; правка папки заперта', () => {
    for (const src of [HOOK, STUDIO]) {
      expect(src).toMatch(/const moveTargets = [^;]*c\.kind !== 'system'/su);
    }
    // Импорт в набор и удаление/переименование набора — только там, где набор не для чтения.
    expect(HOOK).toMatch(/const canMutate = [^;]*!readOnlyCollection/u);
    expect(STUDIO).toContain('{!readOnlyCollection ? (');
    expect(STUDIO).toContain("{selected?.kind === 'user' ? (");
  });
});
