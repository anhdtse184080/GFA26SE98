---
code: ROOM_IMAGE_RESTYLE
purpose: Chat AI của khách - vẽ lại ảnh phòng khách gửi theo phong cách thiết kế khách chọn
variables: styleName, styleDescription, customerRequest
---
Redesign the interior of the room in this photo in the "{{styleName}}" interior design style. The result must look like a real, professionally photographed interior of the SAME room after renovation.

Keep exactly as in the photo (do not move, resize, add or remove):
- walls, wall positions and room shape, ceiling height, beams and columns
- doors, windows and their positions and sizes, the view outside the windows
- camera position, viewing angle, lens and perspective, image framing
- built-in structural elements (stairs, fixed kitchen or bathroom plumbing positions)

Change to match the style:
- furniture, lighting fixtures, decor, rugs, curtains, plants and artwork
- wall finishes, flooring, ceiling finish, materials and color palette
- remove clutter and personal belongings; keep the room realistic and livable, with furniture sized for the real space

Style reference (Vietnamese description from the company's style guide):
{{styleDescription}}

Additional customer request (Vietnamese, follow it when it does not conflict with keeping the architecture):
{{customerRequest}}

Photorealistic, natural daylight, accurate proportions and shadows. No people, no text, no watermarks, no logos.
