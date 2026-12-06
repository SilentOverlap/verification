import { startPaddedParticipant } from '../browser-psi/psi.mjs';

let participant;
self.onmessage = ({ data: { stage, value } }) => {
  try {
    let result;
    if (stage === 'offer' && !participant) {
      participant = startPaddedParticipant(value);
      result = participant.offer();
    } else if (stage === 'reply') {
      result = participant.reply(value);
    } else if (stage === 'finish') {
      result = participant.finish(value);
    } else throw Error('Invalid stage');
    self.postMessage({ stage, result });
  } catch {
    participant?.close();
    self.postMessage({ failed: true });
    self.close();
  }
};
