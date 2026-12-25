// The print job behind "Try an example": made up, with six faults the checks find. The keys are the form's field names.
export const EXAMPLE_NOTE = 'The form holds an example, not your job: a made-up A3 poster. "Clear the form" takes it away.';

export const EXAMPLE = {
  target: 'print',
  trimW: '297', trimH: '420',
  bleed: '2', // under 3 mm: error
  safe: '2', // under 3 mm: warning
  colour: 'RGB', // warning
  ink: '320', // over 300%: warning
  text: '5', // under 6 pt: warning
  stroke: '0.5',
  fonts: 'all',
  fontNames: '',
  pdf: 'pdfx',
  images: [{ name: 'photo.jpg', pxW: '1600', pxH: '1200', mmW: '297', mmH: '222' }], // about 137 ppi: error
};
