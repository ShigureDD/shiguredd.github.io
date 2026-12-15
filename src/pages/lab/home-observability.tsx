import type {ReactNode} from 'react';
import LabPage from '@site/src/components/home/LabPage';
import Observability from '@site/src/components/home/variants/Observability';

const FONTS =
  'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap';

export default function Page(): ReactNode {
  return (
    <LabPage title="Observability dashboard" fonts={FONTS}>
      <Observability />
    </LabPage>
  );
}
