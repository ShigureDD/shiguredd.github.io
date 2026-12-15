import type {ReactNode} from 'react';
import Head from '@docusaurus/Head';
import Layout from '@theme/Layout';

type Props = {
  title: string;
  /** Google Fonts stylesheet URL for this layout. */
  fonts?: string;
  children: ReactNode;
};

/** Wrapper for home page layout previews. Previews are not indexed by search engines. */
export default function LabPage({title, fonts, children}: Props): ReactNode {
  return (
    <Layout title={`Home preview: ${title}`} description={`Home page layout preview: ${title}`}>
      <Head>
        <meta name="robots" content="noindex,nofollow" />
        {fonts && <link rel="preconnect" href="https://fonts.googleapis.com" />}
        {fonts && <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />}
        {fonts && <link rel="stylesheet" href={fonts} />}
      </Head>
      {children}
    </Layout>
  );
}
