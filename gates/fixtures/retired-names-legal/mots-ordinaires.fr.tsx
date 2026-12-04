// POSITIVE FIXTURE: the same ordinary French as mots-ordinaires.fr.ts, written
// the way a screen wraps it: a JSX space or a tag between the words. The board
// runs the gate on this file and requires a pass.
export const Personnaliser = () => <Text>Personnaliser ma{' '}boutique</Text>;
export const Shopping = () => <Text>Je fais mon <strong>shopping</strong></Text>;
export const Ouvrir = () => <Text>Ouvrir mon{' '}Shop+</Text>;
export const Vitrine = () => <Text>Voilà ma <strong>boutique</strong></Text>;
