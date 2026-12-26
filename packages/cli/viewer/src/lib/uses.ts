/** What a reader does. A press can begin before the newer report loads: then only its click comes in the load. */
export const USES = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'click'];
/** Before the name of what they do in a story, when it comes to the page's window. A story is a frame, which keeps its
 *  events, and as a plain `keydown` a letter typed in a field there would be a shortcut. */
export const IN_STORY = 'story-';
