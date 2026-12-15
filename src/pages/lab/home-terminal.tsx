import type {ReactNode} from 'react';
import LabPage from '@site/src/components/home/LabPage';
import Terminal from '@site/src/components/home/variants/Terminal';

const fonts =
  'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Sora:wght@400;600&display=swap';

export default function Page(): ReactNode {
  return (
    <LabPage title="Terminal session" fonts={fonts}>
      <Terminal />
    </LabPage>
  );
}
