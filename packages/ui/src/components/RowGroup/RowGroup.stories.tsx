import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { Select } from '../Select';
import { GroupRow, RowGroup, SwitchRow } from './RowGroup';

function Demo() {
  const [speed, setSpeed] = useState('1.0');
  const [rewind, setRewind] = useState(true);
  return (
    <div style={{ maxWidth: 390 }}>
      <RowGroup title="Playback" footer="A speed you set on the player stays with that book.">
        <Select
          variant="row"
          label="Default speed"
          value={speed}
          onChange={setSpeed}
          options={['1.0', '1.2', '1.5'].map((v) => ({ value: v, label: `${v}×` }))}
        />
        <SwitchRow label="Rewind after a pause" checked={rewind} onChange={setRewind} />
        <GroupRow label="Version" value="1.0.0" />
        <GroupRow label="Player log" href="/debug" onNavigate={() => {}} />
        <GroupRow label="GitHub" href="https://example.com" />
        <GroupRow label="Sign out" danger onClick={() => {}} />
      </RowGroup>
    </div>
  );
}

const meta = { title: 'Common/RowGroup', component: Demo } satisfies Meta<typeof Demo>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every kind of row. Choosing and switching both show at the row's end. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.selectOptions(c.getByLabelText('Default speed'), '1.5');
    await expect(c.getByLabelText('Default speed')).toHaveValue('1.5');
    const rewind = c.getByRole('switch', { name: 'Rewind after a pause' });
    await expect(rewind).toBeChecked();
    await userEvent.click(c.getByText('Rewind after a pause'));
    await expect(rewind).not.toBeChecked();
  },
};
