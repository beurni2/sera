// NEGATIVE FIXTURE: a label wrapped over two lines still shows the retired
// name on the screen, the two words side by side. The gate must refuse it.
export const Titre = () => (
  <Text>
    Bienvenue dans Ma
    Boutique
  </Text>
);
