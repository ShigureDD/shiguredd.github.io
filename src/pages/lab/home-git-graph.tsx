import type {ReactNode} from 'react';
import LabPage from '@site/src/components/home/LabPage';
import GitGraph from '@site/src/components/home/variants/GitGraph';

export default function Page(): ReactNode {
  return (
    <LabPage
      title="Git graph"
      fonts="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
      <GitGraph />
    </LabPage>
  );
}
