import type { BubbleColor } from "./styles";

/** The color of his own bubbles in each app, so the text looks as it will in the chat. */
export const APP_BUBBLES: Record<string, BubbleColor> = {
  wa: { light: "#d9fdd3", dark: "#005c4b" },
  zalo: { light: "#d6e9ff", dark: "#1d4a86" },
};

/** App marks for the card's head. Fixed fills: they keep their colors in light and dark. */
export const APP_ICONS: Record<string, { svg: string }> = {
  wa: {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#25d366"/><path fill="#fff" d="M16.05 6.4a9.5 9.5 0 0 0-8.13 14.4L6.6 25.6l4.95-1.29A9.5 9.5 0 1 0 16.05 6.4Zm0 1.74a7.76 7.76 0 1 1-3.96 14.43l-.28-.17-2.94.77.79-2.86-.19-.3a7.76 7.76 0 0 1 6.58-11.87Zm-3.3 3.63c-.18 0-.47.07-.72.34-.24.27-.94.92-.94 2.24 0 1.32.96 2.6 1.1 2.78.13.18 1.87 2.99 4.6 4.07 2.28.9 2.74.72 3.24.68.5-.05 1.6-.66 1.82-1.29.23-.63.23-1.17.16-1.29-.07-.11-.25-.18-.52-.31-.27-.14-1.6-.79-1.84-.88-.25-.09-.43-.13-.61.14-.18.27-.7.88-.86 1.06-.16.18-.31.2-.58.07-.27-.14-1.14-.42-2.17-1.34-.8-.71-1.34-1.6-1.5-1.87-.16-.27-.02-.41.12-.55.12-.12.27-.31.4-.47.14-.16.18-.27.27-.45.1-.18.05-.34-.02-.47-.07-.14-.6-1.46-.84-2-.22-.52-.44-.45-.6-.46Z"/></svg>',
  },
  email: {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#5b6472"/><path fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" d="M7.5 10h17v12.5h-17Zm.6.6 7.9 6.9 7.9-6.9"/></svg>',
  },
  zalo: {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0068ff"/><path fill="#fff" d="M8.6 9h14.2v2.7L12.7 21.6h10.3V25H8.2v-2.7L18.3 12.4H8.6Z"/></svg>',
  },
};
