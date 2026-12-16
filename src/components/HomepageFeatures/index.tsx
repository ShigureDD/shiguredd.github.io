import type {ReactNode} from 'react';
import clsx from 'clsx';
import Translate from '@docusaurus/Translate';
import Heading from '@theme/Heading';
import styles from './styles.module.css';
import MountainSvg from '@site/static/img/undraw_docusaurus_mountain.svg';
import TreeSvg from '@site/static/img/undraw_docusaurus_tree.svg';
import ReactSvg from '@site/static/img/undraw_docusaurus_react.svg';

type FeatureItem = {
  title: ReactNode;
  Svg: React.ComponentType<React.ComponentProps<'svg'>>;
  description: ReactNode;
};

const FeatureList: FeatureItem[] = [
  {
    title: (
      <Translate id="homepage.features.easyToUse.title" description="Feature 1 title">
        Easy to Use
      </Translate>
    ),
    Svg: MountainSvg,
    description: (
      <Translate id="homepage.features.easyToUse.description" description="Feature 1 description">
        Docusaurus was designed from the ground up to be easily installed and
        used to get your website up and running quickly.
      </Translate>
    ),
  },
  {
    title: (
      <Translate id="homepage.features.focusOnMatters.title" description="Feature 2 title">
        Focus on What Matters
      </Translate>
    ),
    Svg: TreeSvg,
    description: (
      <Translate
        id="homepage.features.focusOnMatters.description"
        description="Feature 2 description"
        values={{docsDir: <code>docs</code>}}>
        {
          "Docusaurus lets you focus on your docs, and we'll do the chores. Go ahead and move your docs into the {docsDir} directory."
        }
      </Translate>
    ),
  },
  {
    title: (
      <Translate id="homepage.features.poweredByReact.title" description="Feature 3 title">
        Powered by React
      </Translate>
    ),
    Svg: ReactSvg,
    description: (
      <Translate id="homepage.features.poweredByReact.description" description="Feature 3 description">
        Extend or customize your website layout by reusing React. Docusaurus can
        be extended while reusing the same header and footer.
      </Translate>
    ),
  },
];

function Feature({title, Svg, description}: FeatureItem) {
  return (
    <div className={clsx('col col--4')}>
      <div className="row flex justify-center items-center">
        <Svg className={styles.featureSvg} role="img" />
      </div>
      <div className="text--center padding-horiz--md">
        <Heading as="h3">{title}</Heading>
        <p>{description}</p>
      </div>
    </div>
  );
}

export default function HomepageFeatures(): ReactNode {
  return (
    <section className={styles.features}>
      <div className="container">
        <div className="row">
          {FeatureList.map((props, idx) => (
            <Feature key={idx} {...props} />
          ))}
        </div>
      </div>
    </section>
  );
}
