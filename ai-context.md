# Project context

## Mandatory application of the context

* Before modifying code, read this entire document and turn its applicable rules into a concrete check for the requested scope
* Before considering a review complete, systematically check the entire scope against every applicable rule and correct every violation found
* Do not claim that a file, change, or project complies with this context without having run those proportionate checks and validations
* If a rule cannot be applied due to a contract, technical limitation, or explicit decision, report the exception and its reason before closing the work
* Do not expand the scope or alter unrequested contracts or behavior; if an additional change is necessary, identify it and request confirmation before applying it

## Code conventions

* Use descriptive and consistent names
* Prioritize readability over complexity
* Prioritize simple solutions over premature optimization
* Keep methods small whenever reasonable
* Extract repeated logic only when it provides real value
* Do not create layers, helpers, or abstractions that only add noise
* Avoid code duplication

## Naming conventions for injectable implementations

* Controllers do not use interfaces or an `impl/` directory; keep their responsibility names and type their handlers in the concrete controller.
* Injectable facade, service, model, and mapper contracts retain their responsibility names: `UsersFacade`, `UsersService`, `UsersModel`, and `UsersMapper`.
* Model interfaces belong directly in `models/`; database-specific implementations belong under `models/impl/`, grouped by database.
* Concrete facade, service, model, and mapper classes in `impl/` use the `Default` prefix: `DefaultUsersFacade`, `DefaultUsersService`, `DefaultUsersModel`, and `DefaultUsersMapper`.
* Outside MVC, name implementations for their concrete responsibility; do not apply an `Impl` suffix by default.
* Reserve the `Utils` suffix for pure utility classes.
* Place pure utility classes directly in `src/utils/`, with their tests directly in the corresponding `tests/utils/` directory.
* The `impl/` directory identifies concrete implementations, but does not require an `Impl` suffix.
* When a module has a single export, use `export default`; for a type alias, use a named `export type` on its declaration because TypeScript does not support `export default type`.
* Declare exports at the end of a file when exporting constants; other exports do not need to be placed at the end.
* Avoid unnecessary abstractions
* Maintain the project's compact style
* If it fits on one line and remains readable, keep it inline
* When an arrow function spans more than one line, use a block body with braces; use an explicit return when it must return a value
* Do not write inline `if` statements; always use a block with braces
* Preserve intentional `value == null` and `value != null` comparisons: they deliberately match both `null` and `undefined`; do not replace them solely to satisfy `eqeqeq`
* Allow simple `if/else` statements when they clearly express two paths, and shallow nesting when it keeps the code clear
* Avoid `else if` chains and deeply nested `if` trees. Prefer early returns, independent conditions, or `continue` when they simplify the code; do not flatten conditions at the cost of readability or added complexity
* Use `switch` when it more clearly represents several discrete cases
* If more code continues in the same block after an `if` block, add a blank line
* Declare each variable with its own `const` or `let`; do not group multiple declarations in the same statement
* Name constants in uppercase with words separated by underscores, including reusable local regexes
* Name static class properties in uppercase with words separated by underscores
* Keep global constants, or those that may be needed globally, such as environment variables, in configuration files
* Keep constants that are only consumed by a class or belong to its responsibility as private static properties of that class
* Declare all module constants at the beginning of the file, after imports and before any class or function; always separate imports and constants with a blank line, keep those that share a responsibility together, and separate semantic groups, such as entities or shared dependencies, with a blank line
* Declare destructuring and constants in the narrowest scope possible; if only one method consumes them, obtain them inside that method. If several methods use the same properties, decide whether their shared use justifies keeping them at module scope
* Do not add unnecessary line breaks
* Do not add comments to explain obvious code
* Do not split strings or expressions only for style if the line is readable and does not clearly exceed the horizontal limit
* In methods, functions, arrow callbacks, and iterators, destructure the properties used when the full object is not needed; when it must be retained, use a descriptive name instead of `it`
* Do not create intermediate variables only to satisfy lint rules if direct destructuring with `let` is clearer
* Do not add unreachable returns only to satisfy lint after a call that throws an error; TypeScript will control that flow when appropriate
* When importing an object-type constant, access the property directly if it is only used once
* Destructure if two or more properties of the object are used, or if the same property is used more than once
* When destructuring an object-type constant in a file, group all consumed properties in a single destructuring expression
* When consuming multiple properties from a nested object, use nested destructuring in a single expression; for example: `const { ERROR_MESSAGES: { typeRequired, typeNotRequired } } = ValidateUtils`
* Prefer keeping the property's original name when destructuring; use a descriptive alias only if it avoids confusion
* Do not unnecessarily rename destructured property names; keep the original name unless a descriptive alias prevents real confusion
* Local schema regexes are declared inline if they are used only once; keep them as local constants only when reused within the same schema
* Static properties and methods that can be destructured must reference other static properties or methods through the class name, never through `this`, to preserve their context when extracted
* Module helpers remain in the module unless they need to be exported; convert external helpers that are used only by a class into private methods of that class, unless doing so breaks a contract or creates a technical conflict
* Preserve typed arrays and structures in mappings when other components need to filter them; convert them to text only in the final presentation layer
* Service and facade methods that receive parameters must group them in an object to allow their contract to be extended
* Methods in other layers that receive parameters and may grow should also group them in an object
* Methods that do not need any parameters must not declare or receive an empty object, and must not introduce an empty parameter type solely to satisfy the object-parameter convention
* In routers and apps, group registrations by HTTP method and separate each group with a blank line; `use` forms its own middleware group

## Encapsulation and property access

Apply the principles of object-oriented programming encapsulation consistently, following Java conventions and adapting them to TypeScript features.

### 1. Internal class state

* Declare internal properties as `private` by default.
* Use `protected` when child classes need to access the state or extend its behavior.
* Avoid exposing internal properties directly through public fields.
* Keep state control within the responsible class.
* Separate the constructor from class properties with a blank line.

### 2. Getters and setters

* Expose encapsulated state only when access is needed; use explicit `getX()` methods when the access is defined by a behavior interface.
* Implement setters or explicit `setX(...)` methods only when external modification is part of the public contract.
* Do not indiscriminately generate native accessors or getter/setter methods for every property.
* Use explicit `getX()` and `setX(...)` methods when implementing a behavior interface. Outside those contracts, prefer native TypeScript accessors (`get` and `set`) for simple access.
* Declare native accessors and explicit getter/setter methods at the end of the public section of the class, immediately before private methods.
* Use specific methods when a modification represents a business operation or involves significant side effects.
* Do not allow external modification of read-only state through either native setters or explicit write methods.

### 3. DTOs and data contracts

* DTOs defined as classes must follow the same encapsulation principles as other classes.
* Declare their properties as `private` or `protected`, according to inheritance needs.
* Expose their values through getters and allow modifications through setters when appropriate.
* Use getters only for read-only properties.
* Avoid unnecessary setters in immutable DTOs.
* Plain objects, data interfaces, types, and configuration structures may use properties directly, without needing to create artificial classes or accessors.
* Maintain the property names and types established in public contracts.
* Ensure that introducing getters and setters does not alter DTO serialization or deserialization.
* When a DTO must be converted to JSON, ensure its properties are correctly included, using an appropriate serialization mechanism when necessary.

### 4. Interfaces and inheritance

* Interfaces must define public contracts without exposing internal implementation details.
* Do not bind an interface or its public data types to an implementation-specific package or technology; use a generic parameter when the implementation determines the type, as with token providers and socket gateways.
* Interfaces that describe class behavior expose methods only, not instance properties or native `get`/`set` accessor signatures. Expose read access through explicit methods such as `getRevision(): number`; declare `setX(...)` methods only when modification is part of the contract.
* Interfaces for data, DTOs, or dependencies may declare properties; mark them `readonly` when consumers should only read them.
* Do not include `private` or `protected` members in interfaces.
* Child classes should preferably use the available getters, setters, or methods, avoiding direct manipulation of inherited properties when controlled access exists.
* Use `protected` only when inheritance justifies it.

### 5. Compatibility and refactoring

* Maintain existing public contracts whenever possible.
* Outside behavior interface contracts, prefer native getters when they improve encapsulation without changing the syntax used by consumers.
* Do not modify public contracts for aesthetic reasons alone.
* Review compatibility before replacing public properties with native accessors or explicit getter/setter methods.
* Consider serialization, enumerability, mutability, and runtime behavior.
* Avoid refactorings that add complexity without genuinely improving the architecture.

### 6. Access modifiers

* Omit `public`, as it is the default access modifier in TypeScript.
* Explicitly declare `private` and `protected` when appropriate.
* Use ECMAScript private fields (`#`) only when runtime privacy must be guaranteed.
* Do not use `protected` indiscriminately if a property can remain `private`.

### General principle

**Encapsulate the state and behavior of classes while maintaining clear and stable public contracts.**

Encapsulation must also apply to DTOs defined as classes, without imposing unnecessary accessors on plain objects, constants, or structures that do not require object-oriented behavior.

Prioritize architectural consistency, maintainability, and compatibility over the mechanical generation of getters and setters.

## Typing and JSDoc

* Represent fixed sets of values with `Object.freeze({ ... } as const)` instead of TypeScript `enum`, following the existing configuration constants

* Define each data type under the entity that owns its data, even when another entity needs it before the owning entity is migrated; add only the types needed at that stage and complete the rest when that entity is migrated

* Reuse dependency types already defined in `types/`; do not redeclare their individual types in implementations
* When a class receives more than one dependency, store them as a single object using its existing dependency type
* When a class receives one dependency, type its property using the existing dependency type's property
* Use generic types only when the contract must preserve a caller-defined type, defer an implementation-specific dependency to the implementation, or model a genuinely variable result
* Do not introduce a generic when a concrete application-owned type expresses the complete contract
* When a method supports a fixed set of input and output types, prefer concrete overloads that preserve each input-to-output relationship over introducing a generic; for example, a mapper can overload its method for each supported model and mapped result
* Implementations must reuse the parameter and data-contract types declared for their public interface; do not recreate equivalent types locally
* Model the actual control flow and contracts with precise types and narrowing whenever possible; do not use type assertions or non-null assertions as a substitute for correct typing
* Use an assertion only when the existing flow or a verified contract guarantees the value but TypeScript cannot express or infer that guarantee; assertions must not invent a guarantee or replace necessary validation
* When an error class is available, prefer checking the error with `instanceof` in the condition before accessing its properties rather than asserting its type
* Public methods of a class that implements an interface or extends an abstract contract omit explicit return types when that contract already defines them; private methods and methods without a contract must declare their return type explicitly
* A non-null assertion is allowed after a validation such as `ApiError.handle` when its verified contract guarantees that a null or undefined value causes an exception, but TypeScript cannot infer that guarantee; do not replace it with a fabricated fallback value
* Use the most specific available type that respects the complete contract of the parameter
* Typing and JSDoc must reflect the complete contract received by the method, not only the properties it uses internally
* If a parameter receives a complete object, preserve and reference its complete type; do not replace it with a partial type, a reduced inline object, or the type of a used property
* For example, `params.authUser` receives the complete authenticated user object: it must be documented with the corresponding complete type even if the method only uses `authUser.username`, never as `{ username: string }` or `string`
* Before documenting a parameter, check its contract and existing types; do not infer or redefine the contract from local use
* Avoid generic types when a more precise alternative exists
* Document base types such as `ApiResponse` and `ApiErrorResponse`
* Document shared data types whose purpose is not obvious
* Do not document CRUD DTOs, such as `LoginRequest`, `UserResponse`, or `UpdateDeviceRequest`
* Behavior interfaces implemented by classes always require a declaration header, even when their name explains their purpose
* Data types and interfaces, including DTOs, component props, context values, configuration, state, and dependencies, do not require class-style headers or `@author`; add brief documentation only when their purpose needs explanation or a base type is explicitly required to be documented
* Do not document `params` as an intermediate object
* Document `params.id`, `params.data`, etc. directly
* Do not add `@returns` if the function does not explicitly return anything
* Maintain consistency throughout the project

## Documentation

### Classes

* All public classes must be documented
* Behavior interfaces implemented by classes must use the same multiline declaration header as classes, with a brief responsibility description and `@author`; keep method contract documentation on the interface
* The description must be brief and direct
* Do not use a period at the end of descriptions

Example:

```js
/**
 * Devices manager
 *
 * @author HattoriHanzo-Ronin
 */
```

### Implementation classes

* Keep TSDoc only on the class declaration in concrete implementations. Place public contract TSDoc on the interface or abstract declaration, including when a static class satisfies the contract structurally. This applies across the API, thumbnail generator, and router cPanel service

### Public methods

* Document public methods at their contract declaration, or on the class method when it defines its own contract outside a concrete implementation
* Do not document controller handlers: their `req` and `res` contract is already defined by Express and JSDoc provides no useful information
* Descriptions must be short and focused on the method's responsibility
* Use `Returns`, `Creates`, `Updates`, `Deletes`, `Inserts` as appropriate
* Do not overexplain internal operation

Example:

```js
/**
 * Returns a device by its identifier
 *
 * @param {string} params.id Device identifier
 * @returns {Promise<Object>} Device
 */
```

### Private methods

* Outside concrete implementations, document only when:

  * The name does not clearly explain its behavior
  * They contain relevant logic
  * They perform complex transformations
  * Their operation is not obvious at a glance

* Do not document obvious private helpers

## Logging

* Follow the complete operation and error flow before choosing where to log; record each failure once at the layer that knows its original cause and has the information needed to diagnose it
* Do not log the same failure again when another layer transforms or propagates it; log a separate event only when it describes a distinct outcome, such as a failed rollback, and include all resources that could not be restored
* Log relevant identifiers and operation context available at the responsible layer, such as the user, session, transfer, router, device MAC, whitelist key, and affected routers when applicable; do not introduce dependencies or catch blocks solely to obtain unnecessary context
* Use error, warning, and information levels according to the outcome and its operational value; do not treat expected cancellations or ordinary validation failures as unexpected errors or generate noise from routine activity
* Keep log messages and text context in English, keep context as readable text, and preserve diagnostic details needed to identify the original failure without exposing credentials or tokens
* Separate context fields with newline characters when constructing the text so each field can be displayed on its own line; preserve commas within field values
* Do not hide identifiers such as MAC addresses or whitelist keys; verify the actual output written by the logger, including sanitization and truncation, rather than assuming that the supplied context is preserved
* When log events are intended for metrics, ensure their meaning and placement do not count the same operation failure more than once
* Measure duration for completed operations when it helps assess performance, especially long-running work; include the total size for completed transfers when available, and make clear whether duration includes preparation, waiting, or pauses
* Record completion and its measurements only when the complete operation has actually succeeded, not for individual internal steps, cancelled work, failed work, or operations without a completion signal; account for retries, resumed transfers, and concurrent work to avoid duplicate or misleading metrics
* For sampled resource peaks, state whether consumption belongs to a process, session, or shared container, record the sampling period and relevant concurrent workload, and report unavailable data as unavailable rather than zero

## Testing

* Keep tests outside `src`, within `tests`
* Replicate the structure of the tested code under `tests`; for example, `src/utils` corresponds to `tests/utils`
* Test behavior, not implementations
* Avoid duplicate tests
* Prioritize cases that provide real value
* Keep tests compact
* Do not add unnecessary blank lines
* Keep inline whenever readable

## Design decisions

* Prioritize clarity over micro-optimizations
* When several valid solutions exist, choose the simplest one that is consistent with the existing architecture
* Do not mix responsibilities
* Respect the existing architecture and placement of each responsibility before creating new files
* Do not rethink the architecture unless there is a real problem
* Construct in `server-postgres` and inject instantiable dependencies with shared state or configuration; inject the class when it does not need to be instantiated or when each instance depends on data that is only available in the consuming logic
* In each router, apply protection middlewares to the specific routes and register `routeNotFound` at the end; this way a nonexistent route responds with 404 before an authentication error

## Expected way of working

* Do not create commits unless the user explicitly requests them
* Commit changes to `ai-context.md` and `README.md` together in a documentation commit separate from code changes
* When commits are requested, separate dependency updates, implementation, tests, and documentation according to their responsibility
* Strictly limit changes to the requested scope; do not modify, fix, or refactor files or code that the user has not asked to touch
* If refactoring is requested, generate the refactored code directly
* Do not respond with plans when the result can be delivered
* Do not propose alternatives unless there is a real decision to make
* If context is missing, request all necessary context at once
* If something cannot be done, say so clearly and immediately
* Maintain decisions already made in the project
* Every excluded file or directory must remain excluded, whether or not it is included in `.gitignore`
* Do not add, track, commit, remove, or reveal excluded files; their changes are kept locally only
