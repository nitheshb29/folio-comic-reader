# Resolve divergent reading positions explicitly

Progress sync runs automatically during ordinary handoffs. If the reader changes their position on two devices independently and the positions differ, the app asks which page should become the shared position. This preserves intentional rereading and avoids guessing based on page number, device clock, or which upload arrives last.

The choice does not block local reading. Preserve the pending position on the device until the reader chooses. An unchanged position, a duplicate update, or both devices landing on the same page does not need a choice.
