import type {ReactNode} from 'react';
import LabPage from '@site/src/components/home/LabPage';
import Blueprint from '@site/src/components/home/variants/Blueprint';

const FONTS = 'https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,100..900&display=swap';

export default function Page(): ReactNode {
  return (
    <LabPage title="Blueprint" fonts={FONTS}>
      <Blueprint />
    </LabPage>
  );
}
