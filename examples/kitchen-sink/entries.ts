/** What the kitchen sink shows: one small view for each thing SwiftUI has. */
import { CGSize } from "tswift/__C";
import { Map as MapView, MapCircle, Marker } from "tswift/_MapKit_SwiftUI";
import { BarMark, Chart, PlottableValue } from "tswift/Charts";
import { Date as FoundationDate } from "tswift/Foundation";
import { Double, Int, String } from "tswift/Swift";
import { equal, keyPath } from "tswift";
import {
  AccessibilityHeadingLevel,
  Alignment,
  Angle,
  AngularGradient,
  AnyShapeStyle,
  Axis,
  bind,
  BlendMode,
  Button,
  Capsule,
  Circle,
  Color,
  ColorPicker,
  ColorScheme,
  ContentUnavailableView,
  ControlSize,
  DatePicker,
  DisclosureGroup,
  Divider,
  DynamicTypeSize,
  Edge,
  Ellipse,
  EllipticalGradient,
  EnvironmentValues,
  Font,
  ForEach,
  Form,
  Gauge,
  Glass,
  GlassEffectContainer,
  Gradient,
  Grid,
  GridItem,
  GridRow,
  Group,
  GroupBox,
  HelpLink,
  HStack,
  Image,
  Label,
  LabeledContent,
  LazyHGrid,
  LazyHStack,
  LazyVGrid,
  LazyVStack,
  LinearGradient,
  List,
  Menu,
  NavigationLink,
  NavigationPath,
  NavigationStack,
  Observable,
  Path,
  Picker,
  PlainListStyle,
  ProgressView,
  RadialGradient,
  Rectangle,
  RoundedBorderTextFieldStyle,
  RoundedRectangle,
  ScrollView,
  Section,
  SecureField,
  SegmentedPickerStyle,
  SettingsLink,
  Slider,
  Spacer,
  type State,
  Stepper,
  SymbolRenderingMode,
  SymbolVariants,
  Tab,
  TabRole,
  TabView,
  Text,
  TextAlignment,
  TextEditor,
  TextField,
  Toggle,
  ToolbarItem,
  UnitPoint,
  View,
  ViewModifier,
  ViewThatFits,
  Visibility,
  VStack,
  when,
  withAnimation,
  ZStack,
} from "tswift/SwiftUI";
import { SymbolEffect } from "tswift/Symbols";

/** A view with one piece of state, as a Swift preview has with `@Previewable`. */
class Stateful<T> extends View {
  private readonly held: State<T>;
  constructor(
    initial: () => T,
    private readonly content: (state: State<T>) => View,
  ) {
    super();
    this.held = this.state(initial);
  }

  body() {
    return this.content(this.held);
  }
}
const stateful = <T>(initial: () => T, content: (state: State<T>) => View): View =>
  new Stateful(initial, content);

const rows =
  (...texts: string[]) =>
  () =>
    texts.map((text) => Text(text));
const caption = (text: string) =>
  Text(text)
    .font(Font.caption)
    .foregroundStyle(Color.secondary);
/** What fills all the space it is offered, given some. */
const swatch = (view: View) => view.frame({ width: 240, height: 140 });
const heart = () => Image({ systemName: "heart" }).font(Font.largeTitle);

/** Changed by one view and read by another. */
class Counter extends Observable {
  count = 0;
}
class CounterButton extends View {
  body() {
    const counter = this.model(Counter);
    return Button("Count", { systemImage: "plus" }, () => {
      counter.count += 1;
    });
  }
}
class CounterView extends View {
  private readonly counter = this.state(() => new Counter());
  body() {
    const counter = this.counter.value;
    return VStack(() => [
      Text(`Counted ${counter.count}`),
      new CounterButton(),
      Stepper("Count", { value: bind(counter, "count") }),
    ]).environment(counter);
  }
}

class Card extends ViewModifier {
  body(content: View) {
    return (
      content
        .padding(16)
        .background(Color.yellow, { in: RoundedRectangle({ cornerRadius: 12 }) })
    );
  }
}

class ReadsEnvironment extends View {
  private readonly scheme = this.environmentValue<ColorScheme>("colorScheme");
  private readonly limit = this.environmentValue<number | null>("lineLimit");
  body() {
    const dark = equal(this.scheme.value, ColorScheme.dark);
    return Text(`${dark ? "Dark" : "Light"}, ${this.limit.value ?? "any number of"} lines`);
  }
}

class Matched extends View {
  private readonly shapes = this.namespace();
  private readonly expanded = this.state(false);
  body() {
    const id = { id: "shape", in: this.shapes.value };
    const shape = Circle().fill(Color.orange);
    return VStack(() => [
      when(
        this.expanded.value,
        () =>
          shape
            .matchedGeometryEffect(id)
            .frame({ width: 120, height: 120 }),
        () =>
          shape
            .matchedGeometryEffect(id)
            .frame({ width: 40, height: 40 }),
      ),
      Button("Move", () => {
        withAnimation(() => {
          this.expanded.value = !this.expanded.value;
        });
      }),
    ]);
  }
}

const cupertino = { latitude: 37.33182, longitude: -122.03118 };
const sales = [
  { id: "Mon", sold: 4 },
  { id: "Tue", sold: 7 },
  { id: "Wed", sold: 5 },
];

export const catalog: Readonly<Record<string, Readonly<Record<string, () => View>>>> = {
  Text: {
    Text: () => Text("Hello, SwiftUI from TypeScript"),
    "Text styles": () =>
      VStack({ spacing: 12 }, () => [
        Text("Large title")
          .font(Font.largeTitle)
          .bold(),
        Text("Headline in red")
          .font(Font.headline)
          .foregroundStyle(Color.red),
        Text("Subheadline, italic")
          .font(Font.subheadline)
          .italic(),
        Text("Body"),
        caption("Caption, muted"),
        HStack(() => [
          Text("Inline ").foregroundStyle(Color.blue),
          Text("color")
            .foregroundStyle(Color.orange)
            .bold(),
        ]),
      ]),
    "Kerning, tracking and baseline": () =>
      VStack(() => [
        Text("kerning").kerning(3),
        Text("tracking").tracking(5),
        HStack(() => [Text("base "), Text("raised").baselineOffset(8)]),
      ]),
    Monospaced: () =>
      VStack(() => [
        Text("12345.6789").monospacedDigit(),
        Text("fn monospaced() -> Text").monospaced(),
      ]),
    Fonts: () =>
      VStack(() => [
        Text("Title, bold and italic").font(
          Font.title
            .bold()
            .italic(),
        ),
        Text("36 points").font(Font.system({ size: 36 })),
      ]),
    Date: () => Text(FoundationDate(), { style: Text.DateStyle.time }),
    Alignment: () =>
      VStack({ spacing: 12 }, () =>
        [TextAlignment.leading, TextAlignment.center, TextAlignment.trailing].map((alignment) =>
          Text("Text long enough to wrap onto several lines, which is where alignment shows.")
            .multilineTextAlignment(alignment)
            .frame({ width: 200 }),
        ),
      ),
  },
  Controls: {
    Button: () =>
      stateful(
        () => 0,
        (taps) =>
          Button(`Tapped ${taps.value} times`, () => {
            taps.value += 1;
          }),
      ),
    "Button styles": () =>
      HStack(() => [
        Button("Large", () => {}).controlSize(ControlSize.large),
        Button("Small", () => {}).controlSize(ControlSize.small),
      ]),
    Toggle: () =>
      stateful(
        () => false,
        (on) =>
          VStack(() => [Toggle("Enable feature", { isOn: on }), caption(on.value ? "On" : "Off")]),
      ),
    TextField: () =>
      stateful(
        () => "edit me",
        (text) =>
          VStack(() => [
            TextField("Placeholder", { text }).textFieldStyle(RoundedBorderTextFieldStyle()),
            caption(`${text.value.length} characters`),
          ]),
      ),
    SecureField: () =>
      stateful(
        () => "",
        (text) =>
          VStack(() => [
            SecureField("Password", { text }),
            caption(`${text.value.length} characters`),
          ]),
      ),
    TextEditor: () =>
      stateful(
        () => "Edit me…",
        (text) => swatch(TextEditor({ text })),
      ),
    Slider: () =>
      stateful(
        () => 0.5,
        (value) => VStack(() => [Slider({ value }), caption(value.value.toFixed(2))]),
      ),
    Stepper: () =>
      stateful(
        () => 1,
        (value) =>
          Stepper(`Count: ${value.value}`, { value, in: { lowerBound: 0, upperBound: 10 } }),
      ),
    Picker: () =>
      stateful(
        () => "Apple",
        (fruit) =>
          VStack(() => [
            Picker("Fruit", { selection: fruit }, () =>
              ForEach(["Apple", "Pear", "Plum"], (name) => Text(name).tag(name)),
            ),
            Picker("Fruit", { selection: fruit }, () =>
              ForEach(["Apple", "Pear", "Plum"], (name) => Text(name).tag(name)),
            ).pickerStyle(SegmentedPickerStyle()),
          ]),
      ),
    ColorPicker: () =>
      stateful(
        () => Color.red,
        (color) =>
          VStack(() => [
            ColorPicker("Pick a color", { selection: color }),
            Circle()
              .fill(color.value)
              .frame({ width: 40, height: 40 }),
          ]),
      ),
    DatePicker: () =>
      stateful(
        () => FoundationDate({ timeIntervalSince1970: 0 }),
        (selection) => DatePicker("When", { selection }),
      ),
    ProgressView: () =>
      VStack(() => [ProgressView("Loading…"), ProgressView("Copying", { value: 0.4 })]),
    Gauge: () => Gauge({ value: 0.6, label: () => Text("Fuel") }),
    Label: () => Label("Favorites", { systemImage: "star.fill" }),
    LabeledContent: () => LabeledContent("Answer", () => Text("42")),
    Link: () => HelpLink(() => {}),
    SettingsLink: () => SettingsLink(() => Text("Open Settings")),
    Menu: () =>
      Menu("Open", () => [Button("Item 1", () => {}), Divider(), Button("Item 2", () => {})]),
    "Menu without indicator": () =>
      Menu("Open", rows("Item 1", "Item 2")).menuIndicator(Visibility.hidden),
  },
  Layout: {
    VStack: () => VStack(rows("top", "middle", "bottom")),
    HStack: () => HStack(rows("left", "center", "right")),
    ZStack: () =>
      ZStack(() => [
        Circle()
          .fill(Color.blue)
          .frame({ width: 80, height: 80 }),
        Text("front"),
      ]),
    Divider: () => VStack(() => [Text("above"), Divider(), Text("below")]),
    Spacer: () => HStack(() => [Text("left"), Spacer(), Text("right")]),
    LazyVStack: () => LazyVStack(rows("row A", "row B", "row C")),
    LazyHStack: () => LazyHStack(rows("col A", "col B", "col C")),
    LazyVGrid: () =>
      LazyVGrid({ columns: [GridItem(), GridItem()] }, () =>
        ForEach([1, 2, 3, 4], (n) => Text(`${n}`)),
      ),
    LazyHGrid: () =>
      LazyHGrid({ rows: [GridItem(), GridItem()] }, () =>
        ForEach([1, 2, 3, 4], (n) => Text(`${n}`)),
      ),
    Grid: () => Grid(() => [GridRow(rows("a", "b")), GridRow(rows("c", "d"))]),
    ScrollView: () =>
      ScrollView(() =>
        ForEach([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], (n) => Text(`Row ${n}`).padding(4)),
      ).frame({ height: 120 }),
    ViewThatFits: () =>
      ViewThatFits(rows("This one is far too long for the room it is given", "Fits")).frame({
        width: 80,
      }),
    Group: () => Group(rows("one", "two")).foregroundStyle(Color.green),
    "Container relative frame": () =>
      ScrollView(Axis.Set.horizontal, {
        content: () =>
          HStack({ spacing: 8 }, () =>
            [Color.mint, Color.teal, Color.cyan, Color.blue].map((color) =>
              color
                .containerRelativeFrame(Axis.Set.horizontal, { count: 3, spacing: 8 })
                .frame({ height: 60 }),
            ),
          ),
      }).frame({ width: 300 }),
    Geometry: () =>
      stateful(
        () => "",
        (size) =>
          VStack(() => [Text("Resize the window"), caption(size.value)])
            .padding(24)
            .onGeometryChange({
              for: CGSize,
              of: (geometry) => geometry.size,
              action: ({ width, height }) => {
                size.value = `${width} by ${height}`;
              },
            }),
      ),
    "Scroll geometry": () =>
      stateful(
        () => 0,
        (offset) =>
          VStack(() => [
            caption(`Scrolled ${Math.round(offset.value)} points`),
            ScrollView(() =>
              ForEach(
                Array.from({ length: 40 }, (_, i) => i),
                (n) => Text(`Row ${n}`),
              ),
            )
              .frame({ height: 120 })
              .onScrollGeometryChange({
                for: Double,
                of: (geometry) => geometry.contentOffset.y,
                action: (_, y) => {
                  offset.value = y;
                },
              }),
          ]),
      ),
  },
  Containers: {
    List: () => List(rows("Row 1", "Row 2", "Row 3")).frame({ height: 140 }),
    "List of values": () =>
      List(() => ForEach(["Alpha", "Beta", "Gamma"], (name) => Text(name)))
        .listStyle(PlainListStyle())
        .frame({ height: 140 }),
    Section: () =>
      List(() =>
        Section({
          content: rows("One", "Two"),
          header: () => Text("Header"),
          footer: () => Text("Footer"),
        }),
      ).frame({ height: 160 }),
    Form: () => Form(rows("Form row 1", "Form row 2")),
    GroupBox: () => GroupBox("Box", rows("inside", "also inside")),
    DisclosureGroup: () =>
      stateful(
        () => true,
        (isExpanded) => DisclosureGroup("Details", { isExpanded }, rows("line 1", "line 2")),
      ),
    TabView: () =>
      stateful(
        () => "first",
        (selection) =>
          TabView({
            selection,
            content: () => [
              Tab("First", { systemImage: "1.circle", value: "first" }, () => Text("First tab")),
              Tab("Second", { systemImage: "2.circle", value: "second" }, () => Text("Second tab")),
              Tab({ value: "search", role: TabRole.search }, () => Text("Search")),
            ],
          }).frame({ height: 140 }),
      ),
    ContentUnavailableView: () =>
      ContentUnavailableView("No Results", {
        systemImage: "magnifyingglass",
        description: Text("Try something else."),
      }),
    "ContentUnavailableView with actions": () =>
      ContentUnavailableView({
        label: () => Label("Nothing here", { systemImage: "tray" }),
        description: () => Text("Add an item to get started."),
        actions: () => Button("Add", () => {}),
      }),
    "ForEach that changes": () =>
      stateful(
        (): readonly number[] => [1, 2, 3],
        (items) =>
          VStack(() => [
            ForEach(items.value, (n) => Text(`Item ${n}`)),
            HStack(() => [
              Button("Add", () => {
                items.value = [...items.value, items.value.length + 1];
              }),
              Button("Remove", () => {
                items.value = items.value.slice(0, -1);
              }),
            ]),
          ]),
      ),
  },
  Navigation: {
    NavigationStack: () =>
      NavigationStack(() =>
        List(() =>
          ForEach(["Lake", "River"], (name) => NavigationLink(name, { value: name })),
        ).navigationDestination({ for: String }, (name) => Text(`You went to ${name}`)),
      ).frame({ height: 160 }),
    NavigationPath: () =>
      stateful(
        () => NavigationPath(),
        (path) =>
          NavigationStack({ path }, () =>
            Button("Go two deep", () => {
              path.value.append(1n);
              path.value.append(2n);
            }).navigationDestination({ for: Int }, (n) => Text(`Level ${n}`)),
          ).frame({ height: 120 }),
      ),
    Toolbar: () =>
      Text("The button is in the window's toolbar").toolbar(() =>
        ToolbarItem(() => Button("Star", { systemImage: "star" }, () => {})),
      ),
    Searchable: () =>
      stateful(
        () => "",
        (text) =>
          NavigationStack(() =>
            List(() =>
              ForEach(
                ["Apple", "Pear", "Plum"].filter((f) => f.includes(text.value)),
                (f) => Text(f),
              ),
            ),
          )
            .searchable({ text, prompt: "Search" })
            .frame({ height: 160 }),
      ),
    Inspector: () =>
      stateful(
        () => true,
        (isPresented) =>
          Button("Show or hide", () => {
            isPresented.value = !isPresented.value;
          })
            .frame({ width: 300, height: 140 })
            .inspector({ isPresented }, () => Text("The inspector")),
      ),
    Sheet: () =>
      stateful(
        () => false,
        (isPresented) =>
          Button("Present", () => {
            isPresented.value = true;
          }).sheet({ isPresented }, () =>
            Button("Close", () => {
              isPresented.value = false;
            }).padding(40),
          ),
      ),
    Alert: () =>
      stateful(
        () => false,
        (isPresented) =>
          Button("Warn", () => {
            isPresented.value = true;
          }).alert("Careful", { isPresented }, () => Button("OK", () => {})),
      ),
    Popover: () =>
      stateful(
        () => false,
        (isPresented) =>
          Button("Explain", () => {
            isPresented.value = true;
          }).popover({ isPresented }, () => Text("Because.").padding(16)),
      ),
  },
  Images: {
    Symbol: () => Image({ systemName: "star.fill" }),
    "Variable symbol": () =>
      Image({ systemName: "wifi", variableValue: 0.5 }).font(Font.largeTitle),
    "Rendering modes": () =>
      HStack(() => [
        heart().symbolRenderingMode(SymbolRenderingMode.hierarchical),
        heart().symbolRenderingMode(SymbolRenderingMode.multicolor),
        heart().symbolVariant(SymbolVariants.fill),
      ]),
    "Symbol effect": () =>
      stateful(
        () => 0,
        (n) =>
          VStack(() => [
            heart().symbolEffect(SymbolEffect.bounce, { value: n.value }),
            Button("Bounce", () => {
              n.value += 1;
            }),
          ]),
      ),
  },
  Shapes: {
    Rectangle: () => swatch(Rectangle().fill(Color.blue)),
    RoundedRectangle: () =>
      swatch(RoundedRectangle({ cornerRadius: 16 }).stroke(Color.blue, { lineWidth: 4 })),
    Circle: () => swatch(Circle().fill(Color.green)),
    Ellipse: () => swatch(Ellipse().fill(Color.orange)),
    Capsule: () => swatch(Capsule().fill(Color.pink)),
    Path: () =>
      swatch(
        Path((path) => {
          path.move({ to: { x: 20, y: 120 } });
          path.addLine({ to: { x: 120, y: 20 } });
          path.addLine({ to: { x: 220, y: 120 } });
          path.closeSubpath();
        }).fill(Color.purple),
      ),
    "Clip shape": () => swatch(Color.teal.clipShape(Capsule())),
  },
  Gradients: {
    LinearGradient: () =>
      swatch(
        LinearGradient({
          colors: [Color.red, Color.blue],
          startPoint: UnitPoint.topLeading,
          endPoint: UnitPoint.bottomTrailing,
        }),
      ),
    RadialGradient: () =>
      swatch(
        RadialGradient({
          gradient: Gradient({ colors: [Color.yellow, Color.red] }),
          center: UnitPoint.center,
          startRadius: 0,
          endRadius: 120,
        }),
      ),
    AngularGradient: () =>
      swatch(
        AngularGradient({
          colors: [Color.red, Color.green, Color.blue, Color.red],
          center: UnitPoint.center,
          angle: Angle.degrees(45),
        }),
      ),
    EllipticalGradient: () => swatch(EllipticalGradient({ colors: [Color.purple, Color.pink] })),
  },
  Modifiers: {
    Opacity: () => Text("Half there").opacity(0.5),
    "Brightness, contrast and grayscale": () =>
      VStack(() => [
        Color.red.brightness(0.3),
        Color.red.contrast(0.4),
        Color.red.grayscale(0.9),
        Color.red.saturation(0.3),
      ]).frame({ width: 200, height: 120 }),
    "Color invert": () => swatch(Color.yellow.colorInvert()),
    "Blend mode": () =>
      ZStack(() => [
        swatch(Color.yellow),
        Text("MULTIPLY")
          .font(Font.largeTitle)
          .foregroundStyle(Color.blue)
          .blendMode(BlendMode.multiply),
      ]),
    Hidden: () => VStack(() => [Text("shown"), Text("hidden").hidden(), Text("shown")]),
    Border: () =>
      Text("Bordered")
        .padding(8)
        .border(Color.red, { width: 2 }),
    "Background and overlay": () =>
      Text("Both")
        .padding(20)
        .background(Color.yellow)
        .overlay({ alignment: Alignment.topTrailing }, () =>
          Circle()
            .fill(Color.red)
            .frame({ width: 12, height: 12 }),
        ),
    "Dark color scheme": () =>
      GroupBox("Forced dark", rows("whatever the system is")).colorScheme(ColorScheme.dark),
    "Dynamic type": () => Text("Larger text").dynamicTypeSize(DynamicTypeSize.accessibility1),
    Edges: () =>
      Text("Padded at the top and leading edge")
        .padding([Edge.Set.top, Edge.Set.leading], 24)
        .border(Color.gray),
    Tap: () =>
      stateful(
        () => 0,
        (taps) =>
          Text(`Tapped ${taps.value} times`).onTapGesture(() => {
            taps.value += 1;
          }),
      ),
    Hover: () =>
      stateful(
        () => false,
        (over) =>
          Text(over.value ? "Over it" : "Move over me")
            .padding(20)
            .onHover((inside) => {
              over.value = inside;
            }),
      ),
    "Any style": () => Text("Erased").foregroundStyle(AnyShapeStyle(Color.indigo)),
    Glass: () =>
      ZStack(() => [
        swatch(
          LinearGradient({
            colors: [Color.orange, Color.purple],
            startPoint: UnitPoint.leading,
            endPoint: UnitPoint.trailing,
          }),
        ),
        GlassEffectContainer(() =>
          Text("Glass")
            .padding(20)
            .glassEffect(Glass.regular, { in: Capsule() }),
        ),
      ]),
    "Background extension": () => swatch(Color.cyan.backgroundExtensionEffect()),
    "Matched geometry": () => new Matched(),
  },
  Accessibility: {
    "Label, hint and value": () =>
      Text("Save")
        .accessibilityLabel("Save the document")
        .accessibilityHint("Writes it to disk")
        .accessibilityValue("unchanged")
        .accessibilitySortPriority(5),
    Heading: () => Text("Heading").accessibilityHeading(AccessibilityHeadingLevel.h1),
    "Not read out": () => Text("Not read out").accessibilityHidden(true),
  },
  State: {
    "Observable model": () => new CounterView(),
    "Custom modifier": () => Text("In a card").modifier(new Card()),
    Environment: () =>
      VStack(() => [
        new ReadsEnvironment(),
        new ReadsEnvironment().environment(keyPath(EnvironmentValues, "lineLimit"), 2n),
      ]),
  },
  "Other frameworks": {
    Map: () =>
      MapView(() => [
        Marker("Apple Park", { coordinate: cupertino }),
        MapCircle({ center: cupertino, radius: 400 }).foregroundStyle(Color.blue.opacity(0.3)),
      ]).frame({ width: 320, height: 200 }),
    Chart: () =>
      Chart(() =>
        ForEach(sales, ({ id, sold }) =>
          BarMark({ x: PlottableValue.value("Day", id), y: PlottableValue.value("Sold", sold) }),
        ),
      ).frame({ width: 320, height: 200 }),
  },
};
