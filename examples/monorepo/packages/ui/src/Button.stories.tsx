import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, ButtonRow } from "./Button";

const meta = {
  component: Button,
  args: { children: "Save" },
} satisfies Meta<typeof Button>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Brand: Story = { args: { tone: "brand" } };

export const Ghost: Story = { args: { tone: "ghost" } };

export const Row: Story = {
  render: () => (
    <ButtonRow>
      <Button tone="brand">Save</Button>
      <Button tone="ghost">Cancel</Button>
    </ButtonRow>
  ),
};
