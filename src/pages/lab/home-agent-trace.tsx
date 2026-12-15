import type {ReactNode} from 'react';
import LabPage from '@site/src/components/home/LabPage';
import AgentTrace from '@site/src/components/home/variants/AgentTrace';

const fonts =
  'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@400;500;700&display=swap';

export default function Page(): ReactNode {
  return (
    <LabPage title="Agent run trace" fonts={fonts}>
      <AgentTrace />
    </LabPage>
  );
}
